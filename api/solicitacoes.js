const { redisGetJSON, redisSetJSON } = require('./_redis');

const SENHA_ADM = process.env.ACLON_ADM_SENHA || 'adm@2026';

const SETORES = ['anuncios', 'operacional_estrategico', 'mercado', 'prevenda', 'full'];
const STATUS = ['a_fazer', 'fazendo', 'concluido'];
const PRIORIDADES = ['urgente', 'alta', 'media', 'baixa'];

function parseBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (e) {
      body = {};
    }
  }
  return body || {};
}

function genId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// Autentica admin (senha_adm) ou colaborador (usuario + senha).
async function autenticar(body) {
  if (body.senha_adm === SENHA_ADM) {
    return { ok: true, adm: true, lider: false, usuario: 'adm', nome: 'ADM', setor: 'adm' };
  }
  const { usuario, senha } = body;
  if (!usuario || !senha) return { ok: false };
  const users = await redisGetJSON('aclon_users', []);
  const f = users.find((u) => u.usuario === usuario && u.senha === senha);
  if (!f) return { ok: false };
  return { ok: true, adm: false, lider: !!f.lider, usuario: f.usuario, nome: f.nome, setor: f.setor };
}

// Solicitações entre setores — quem vê:
// - admin e líderes: todas;
// - colaborador: as destinadas ao seu setor + as que ele mesmo criou.
// O filtro é feito AQUI, no servidor: quem não pode ver nunca recebe o dado.
function visivel(a, s) {
  return a.adm || a.lider || s.setorDestino === a.setor || s.criadoPorUsuario === a.usuario;
}
// Quem pode mover/atender: setor de destino, líderes e admin.
function podeOperar(a, s) {
  return a.adm || a.lider || s.setorDestino === a.setor;
}
function podeExcluir(a, s) {
  return a.adm || a.lider || (s.criadoPorUsuario === a.usuario && s.status === 'a_fazer');
}

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'method not allowed' });
      return;
    }
    const body = parseBody(req);
    const a = await autenticar(body);
    if (!a.ok) {
      res.status(401).json({ error: 'não autorizado' });
      return;
    }

    let lista = await redisGetJSON('aclon_solicitacoes', []);
    const responder = () => res.status(200).json({ ok: true, solicitacoes: lista.filter((s) => visivel(a, s)) });

    const acao = body.acao;

    if (acao === 'listar') {
      responder();
      return;
    }

    if (acao === 'criar') {
      const n = body.novo || {};
      const titulo = (n.titulo || '').trim();
      if (!titulo || !SETORES.includes(n.setorDestino)) {
        res.status(400).json({ error: 'dados incompletos' });
        return;
      }
      if (!a.adm && !a.lider && n.setorDestino === a.setor) {
        res.status(400).json({ error: 'para o seu próprio setor, use Minhas Demandas' });
        return;
      }
      lista.unshift({
        id: genId(),
        titulo,
        descricao: (n.descricao || '').trim(),
        setorOrigem: a.setor,
        setorDestino: n.setorDestino,
        prioridade: PRIORIDADES.includes(n.prioridade) ? n.prioridade : 'media',
        prazo: n.prazo || null,
        status: 'a_fazer',
        responsavel: null,
        criadoPor: a.nome,
        criadoPorUsuario: a.usuario,
        criadoEm: new Date().toISOString(),
        concluidoEm: null,
      });
      await redisSetJSON('aclon_solicitacoes', lista);
      responder();
      return;
    }

    const idx = lista.findIndex((s) => s.id === body.id);
    if (idx === -1 || !visivel(a, lista[idx])) {
      res.status(404).json({ error: 'solicitação não encontrada' });
      return;
    }
    const s = lista[idx];

    if (acao === 'mover') {
      if (!podeOperar(a, s) || !STATUS.includes(body.status)) {
        res.status(403).json({ error: 'sem permissão' });
        return;
      }
      s.status = body.status;
      s.concluidoEm = body.status === 'concluido' ? new Date().toISOString() : null;
      // quem do setor de destino começa a atender passa a ser o responsável
      if (body.status !== 'a_fazer' && !s.responsavel && !a.adm) s.responsavel = a.usuario;
      await redisSetJSON('aclon_solicitacoes', lista);
      responder();
      return;
    }

    if (acao === 'excluir') {
      if (!podeExcluir(a, s)) {
        res.status(403).json({ error: 'sem permissão' });
        return;
      }
      lista.splice(idx, 1);
      await redisSetJSON('aclon_solicitacoes', lista);
      responder();
      return;
    }

    res.status(400).json({ error: 'ação inválida' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};
