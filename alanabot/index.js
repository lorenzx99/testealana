import makeWASocket, {
  useMultiFileAuthState, DisconnectReason,
  fetchLatestBaileysVersion, jidNormalizedUser, downloadMediaMessage
} from '@whiskeysockets/baileys'
import readline from 'readline'
import pino from 'pino'
import fs from 'fs'
import http from 'http'
import crypto from 'crypto'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileP = promisify(execFile)

// ---------- CHAVE DA API DO GEMINI (troque aqui quando quiser) ----------
const GEMINI_API_KEY = ''                 // pegue em aistudio.google.com/apikey
const GEMINI_MODEL = 'gemini-2.5-flash'   // modelo usado no /ia e no /dizer

const NOME = 'Alana'
const TEMPO_BR = 5 * 60 * 1000       // validade do "br jogar"
const TEMPO_CONFIRMA = 30 * 1000     // prazo para confirmar o ban geral
const convites = new Map()
const confirmacoes = new Map()

const MAX_MSGS = 50
const MIN_SEG = 2
const MAX_SEG = 3600
const ARQUIVO = 'comandos.json'
const RESERVADOS = [
  '/ban', '/admn', '/addadm', '/addpessoa', '/menu', '/criar', '/apagar', '/parar', '/filtro',
  '/farmaraura', '/sile', '/dessile', '/bloqmsg', '/desbloqmsg', '/bloqcmd', '/desbloqcmd', '/figurinhas', '/painelmeu', '/rep', '/calc', '/fig', '/figsom', '/play', '/ia', '/ajuda'
]
// Palavrões e abreviações: edite a lista como quiser
const PALAVROES = `caralho caralhos carai krl crl porra porras poha foder fuder fodase foda fodido fudido fude fode
vsf vsfd vtnc vtmnc tnc tmnc fdp fdps pqp merda merdas bosta puta putas puto putaria
arrombado arrombada cuzao cuzona cu cacete buceta bct piroca viado corno vagabundo vagabunda desgracado desgracada`
const limpar = t => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/(.)\1+/g, '$1')
const PROIBIDAS = new Set(PALAVROES.split(/\s+/).map(limpar))
const ARQ_PALAVRAS = 'palavras.json'          // palavras adicionadas pelo painel
const extras = new Set(fs.existsSync(ARQ_PALAVRAS) ? JSON.parse(fs.readFileSync(ARQ_PALAVRAS, 'utf8')) : [])
const temPalavrao = t => limpar(t).split(/[^a-z0-9]+/).some(p => PROIBIDAS.has(p) || extras.has(p))

// Dono do painel (com e sem o 9, pois o WhatsApp usa os dois formatos)
const DONO = ['5511933218351', '551133218351'].map(n => `${n}@s.whatsapp.net`)
const esperando = new Set()          // painel aguardando a palavra
const ARQ_REGISTROS = 'registros.json'
const registros = fs.existsSync(ARQ_REGISTROS) ? JSON.parse(fs.readFileSync(ARQ_REGISTROS, 'utf8')) : []
const ultimoReenvio = new Map()
const PAUSA_REENVIO = 30 * 1000
const ARQ_FILTRO = 'filtro.json'
const filtro = new Set(fs.existsSync(ARQ_FILTRO) ? JSON.parse(fs.readFileSync(ARQ_FILTRO, 'utf8')) : [])
const rodando = new Map()            // grupo -> envio em andamento
const enviadas = new Set()           // mensagens do próprio bot (ignoradas)
let comandos = {}                    // comandos[grupo][nome] = { qtd, seg, texto }
if (fs.existsSync(ARQUIVO)) comandos = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8'))
const salvar = () => fs.writeFileSync(ARQUIVO, JSON.stringify(comandos, null, 2))

const ARQ_PROIBIDOS = 'proibidos.json'
let proibidos = fs.existsSync(ARQ_PROIBIDOS)
  ? JSON.parse(fs.readFileSync(ARQ_PROIBIDOS, 'utf8')) : { cantores: [], musicas: [] }
const salvarProibidos = () => fs.writeFileSync(ARQ_PROIBIDOS, JSON.stringify(proibidos, null, 2))
const bloqueado = t => {
  const limpo = limpar(t)
  return proibidos.cantores.some(c => limpo.includes(limpar(c))) ||
    proibidos.musicas.some(m => limpo.includes(limpar(m)))
}

const ARQ_IA_LOG = 'ia_usos.json'
let iaLog = fs.existsSync(ARQ_IA_LOG) ? JSON.parse(fs.readFileSync(ARQ_IA_LOG, 'utf8')) : []
const calcativo = new Set()          // grupos com a calculadora ligada
const gruposCache = new Map()        // dono -> lista de grupos (para /dizer)
const listaNumerada = new Map()      // grupo -> jids na ordem mostrada (para /ban numero)

const ARQ_BANIDOS_BOT = 'usuarios_banidos.json'
let usuariosBanidos = new Set(
  fs.existsSync(ARQ_BANIDOS_BOT) ? JSON.parse(fs.readFileSync(ARQ_BANIDOS_BOT, 'utf8')) : []
)
const salvarBanidosBot = () => fs.writeFileSync(ARQ_BANIDOS_BOT, JSON.stringify([...usuariosBanidos], null, 2))
// Moderação persistente por grupo: mensagens apagadas e comandos bloqueados.
const ARQ_MODERACAO = 'moderacao_grupos.json'
let moderacao = fs.existsSync(ARQ_MODERACAO)
  ? JSON.parse(fs.readFileSync(ARQ_MODERACAO, 'utf8')) : {}
const salvarModeracao = () => fs.writeFileSync(ARQ_MODERACAO, JSON.stringify(moderacao, null, 2))
const estadoModeracao = grupo => (moderacao[grupo] ||= { sile: {}, bloqmsg: [], bloqcmd: [] })
const idMencionado = msg => msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0]

const normalizarNumero = valor => String(valor || '').replace(/\D/g, '')
const jidDoNumero = valor => {
  const numero = normalizarNumero(valor)
  if (numero.length < 10 || numero.length > 15) return null
  return `${numero}@s.whatsapp.net`
}
const ARQ_CONTATOS = path.resolve('contatos.json')
let contatos = fs.existsSync(ARQ_CONTATOS) ? JSON.parse(fs.readFileSync(ARQ_CONTATOS, 'utf8')) : {}
const salvarContatos = () => fs.writeFileSync(ARQ_CONTATOS, JSON.stringify(contatos, null, 2))
// Contatos informados pelo dono do painel. São adicionados sem apagar a agenda já sincronizada.
const CONTATOS_INICIAIS = [
  ['5511947810828', 'pai Wiliam'],
  ['5511943438196', 'amor'],
  ['5511924245991', 'agatha'],
  ['5511917156480', 'livia']
]
for (const [numero, nome] of CONTATOS_INICIAIS) {
  const jid = `${numero}@s.whatsapp.net`
  if (!contatos[jid]) contatos[jid] = nome
}
salvarContatos()
// Recarrega o arquivo em cada consulta do painel: contatos podem ter sido
// sincronizados depois que o processo iniciou ou o arquivo pode ter sido criado depois.
function recarregarContatosDisco() {
  try {
    if (!fs.existsSync(ARQ_CONTATOS)) return
    const lidos = JSON.parse(fs.readFileSync(ARQ_CONTATOS, 'utf8'))
    if (lidos && typeof lidos === 'object' && !Array.isArray(lidos)) contatos = { ...contatos, ...lidos }
  } catch (e) { console.warn('Não foi possível reler contatos.json:', e.message) }
}
function normalizarJidContato(valor) {
  const v = String(valor || '').trim()
  if (v.endsWith('@lid')) return v.replace(/:\d+(?=@lid$)/, '')
  if (v.endsWith('@s.whatsapp.net')) return norm(v)
  return jidDoNumero(v)
}

// Estatísticas de comandos por pessoa e por comando (dados locais do bot).
const ARQ_STATS_COMANDOS = 'estatisticas_comandos.json'
let statsComandos = fs.existsSync(ARQ_STATS_COMANDOS) ? JSON.parse(fs.readFileSync(ARQ_STATS_COMANDOS, 'utf8')) : { users: {}, commands: {} }
function salvarStatsComandos() { fs.writeFileSync(ARQ_STATS_COMANDOS, JSON.stringify(statsComandos, null, 2)) }
function nomeSalvoDoUsuario(jids, pushName = '') {
  for (const jid of jids.filter(Boolean)) {
    if (contatos[jid]) return contatos[jid]
  }
  return pushName || 'Nome não disponível'
}
function registrarUsoComando(msg, cmd, grupo) {
  const possiveis = [msg.key?.participantAlt, msg.key?.participant].filter(Boolean)
  const autorId = possiveis.find(j => j.endsWith('@s.whatsapp.net')) || possiveis[0] || (msg.key?.fromMe ? 'me' : 'desconhecido')
  const nome = nomeSalvoDoUsuario(possiveis, msg.pushName || '')
  const usuario = statsComandos.users[autorId] ||= { name: nome, total: 0, commands: {} }
  if (nome && nome !== 'Nome não disponível') usuario.name = nome
  usuario.total++
  usuario.commands[cmd] = (usuario.commands[cmd] || 0) + 1
  statsComandos.commands[cmd] = (statsComandos.commands[cmd] || 0) + 1
  usuario.lastGroup = grupo
  salvarStatsComandos()
}
function resumoStatsComandos() {
  const users = Object.values(statsComandos.users).map(u => ({ name: u.name || 'Nome não disponível', total: u.total || 0, commands: u.commands || {} }))
  const commands = Object.entries(statsComandos.commands).map(([name, total]) => ({ name, total }))
  return { usersMost: [...users].sort((a,b)=>b.total-a.total).slice(0,10), usersLeast: [...users].sort((a,b)=>a.total-b.total).slice(0,10), commandsMost: [...commands].sort((a,b)=>b.total-a.total).slice(0,10), commandsLeast: [...commands].sort((a,b)=>a.total-b.total).slice(0,10), users }
}
let sockPainel = null
const ARQ_HISTORICO = 'historico_grupos.json'
let historicoGrupos = fs.existsSync(ARQ_HISTORICO) ? JSON.parse(fs.readFileSync(ARQ_HISTORICO, 'utf8')) : {}
const JANELA_HISTORICO = 5 * 60 * 60 * 1000
function salvarHistorico() {
  const limite = Date.now() - JANELA_HISTORICO
  for (const [jid, msgs] of Object.entries(historicoGrupos)) {
    historicoGrupos[jid] = msgs.filter(m => m.timestamp >= limite).slice(-500)
    if (!historicoGrupos[jid].length) delete historicoGrupos[jid]
  }
  fs.writeFileSync(ARQ_HISTORICO, JSON.stringify(historicoGrupos))
}
function registrarMensagemGrupo(msg) {
  const jid = msg.key?.remoteJid
  if (!jid?.endsWith('@g.us') || !msg.message) return
  const timestamp = Number(msg.messageTimestamp || Math.floor(Date.now()/1000)) * 1000
  if (timestamp < Date.now() - JANELA_HISTORICO) return
  const conteudo = msg.message.conversation || msg.message.extendedTextMessage?.text || msg.message.imageMessage?.caption || msg.message.videoMessage?.caption || (msg.message.imageMessage ? '[imagem]' : msg.message.videoMessage ? '[vídeo]' : msg.message.audioMessage ? '[áudio]' : msg.message.documentMessage ? '[documento]' : '[mensagem]')
  const autorJid = msg.key.participant || msg.key.participantAlt || (msg.key.fromMe ? 'me' : '')
  const nome = msg.pushName || contatos[autorJid] || (autorJid === 'me' ? 'Você' : (autorJid.split('@')[0] || 'Participante'))
  const arr = historicoGrupos[jid] ||= []
  if (msg.key.id && arr.some(m => m.id === msg.key.id)) return
  arr.push({ id: msg.key.id || `${timestamp}-${arr.length}`, timestamp, name: nome, sender: autorJid, text: String(conteudo).slice(0, 4000), fromMe: !!msg.key.fromMe })
  salvarHistorico()
}

// Histórico de conversas individuais (limitado às últimas 5 horas).
const ARQ_HISTORICO_PRIVADOS = 'historico_privados.json'
let historicoPrivados = fs.existsSync(ARQ_HISTORICO_PRIVADOS) ? JSON.parse(fs.readFileSync(ARQ_HISTORICO_PRIVADOS, 'utf8')) : {}
function salvarHistoricoPrivados() {
  const limite = Date.now() - JANELA_HISTORICO
  for (const [jid, msgs] of Object.entries(historicoPrivados)) {
    historicoPrivados[jid] = msgs.filter(m => m.timestamp >= limite).slice(-300)
    if (!historicoPrivados[jid].length) delete historicoPrivados[jid]
  }
  fs.writeFileSync(ARQ_HISTORICO_PRIVADOS, JSON.stringify(historicoPrivados))
}
function textoDaMensagem(message = {}) {
  return message.conversation || message.extendedTextMessage?.text || message.imageMessage?.caption || message.videoMessage?.caption || message.documentMessage?.caption || (message.imageMessage ? '[imagem]' : message.videoMessage ? '[vídeo]' : message.audioMessage ? '[áudio]' : message.documentMessage ? '[documento]' : '[mensagem]')
}
function registrarMensagemPrivada(msg) {
  if (!msg?.message || msg.key?.remoteJid?.endsWith('@g.us')) return
  // Prefere o identificador telefônico quando disponível; caso contrário,
  // mantém o LID para não descartar a conversa individual.
  const jid = [msg.key?.remoteJid, msg.key?.remoteJidAlt].find(v => v?.endsWith('@s.whatsapp.net'))
    || [msg.key?.remoteJid, msg.key?.remoteJidAlt].find(v => v?.endsWith('@lid'))
  if (!jid) return
  const timestamp = Number(msg.messageTimestamp || Math.floor(Date.now() / 1000)) * 1000
  if (timestamp < Date.now() - JANELA_HISTORICO) return
  const nome = msg.key.fromMe ? (contatos[jid] || jid.split('@')[0]) : (msg.pushName || contatos[jid] || jid.split('@')[0])
  if (!msg.key.fromMe && msg.pushName && contatos[jid] !== msg.pushName) { contatos[jid] = msg.pushName; salvarContatos() }
  const arr = historicoPrivados[jid] ||= []
  if (msg.key.id && arr.some(m => m.id === msg.key.id)) return
  arr.push({ id: msg.key.id || `${timestamp}-${arr.length}`, timestamp, name: nome, text: String(textoDaMensagem(msg.message)).slice(0, 4000), fromMe: !!msg.key.fromMe })
  salvarHistoricoPrivados()
}

const norm = j => (j ? jidNormalizedUser(j) : '')
const ids = p => [p.id, p.lid, p.phoneNumber, p.jid].filter(Boolean).map(norm)
const achar = (membros, jid) => membros.find(p => ids(p).includes(norm(jid)))
const pausa = ms => new Promise(r => setTimeout(r, ms))
const agora = () => new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })

// ---------- CALCULADORA SEGURA (sem eval, para não rodar código arbitrário) ----------
function calcular(expr) {
  const limpo = expr.replace(/,/g, '.').trim()
  if (!limpo || limpo.length > 200) return null
  if (!/^[0-9+\-*/%^().\s]+$/.test(limpo)) return null
  if (!/[0-9]/.test(limpo)) return null
  let i = 0
  const pularEspacos = () => { while (limpo[i] === ' ') i++ }
  function numero() {
    pularEspacos()
    const inicio = i
    if (!/[0-9.]/.test(limpo[i] || '')) throw new Error('num')
    while (/[0-9.]/.test(limpo[i] || '')) i++
    return parseFloat(limpo.slice(inicio, i))
  }
  function fator() {
    pularEspacos()
    if (limpo[i] === '-') { i++; return -fator() }
    if (limpo[i] === '+') { i++; return fator() }
    if (limpo[i] === '(') {
      i++
      const v = expressao()
      pularEspacos()
      if (limpo[i] !== ')') throw new Error('parentese')
      i++
      return v
    }
    return numero()
  }
  function potencia() {
    let v = fator()
    pularEspacos()
    if (limpo[i] === '^') {
      i++
      const exp = potencia()
      if (Math.abs(exp) > 1000) throw new Error('expoente')
      v = Math.pow(v, exp)
    }
    return v
  }
  function termo() {
    let v = potencia()
    pularEspacos()
    while (limpo[i] === '*' || limpo[i] === '/' || limpo[i] === '%') {
      const op = limpo[i]; i++
      const d = potencia()
      if (op === '*') v *= d
      else { if (d === 0) throw new Error('zero'); v = op === '/' ? v / d : v % d }
      pularEspacos()
    }
    return v
  }
  function expressao() {
    let v = termo()
    pularEspacos()
    while (limpo[i] === '+' || limpo[i] === '-') {
      const op = limpo[i]; i++
      const d = termo()
      v = op === '+' ? v + d : v - d
      pularEspacos()
    }
    return v
  }
  try {
    const resultado = expressao()
    pularEspacos()
    if (i !== limpo.length) return null
    if (!Number.isFinite(resultado)) return null
    const arred = Math.round(resultado * 1e9) / 1e9
    return `🧮 ${arred}`
  } catch { return null }
}

// ---------- CONVERSÕES COM FFMPEG (precisa de "pkg install ffmpeg") ----------
async function comPastaTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alana-'))
  try { return await fn(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

async function paraFigurinha(bufferImg) {
  return comPastaTemp(async dir => {
    const entrada = path.join(dir, 'in')
    const saida = path.join(dir, 'out.webp')
    fs.writeFileSync(entrada, bufferImg)
    await execFileP('ffmpeg', ['-y', '-i', entrada, '-vf',
      'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000',
      '-c:v', 'libwebp', '-q:v', '75', '-loop', '0', '-an', '-vsync', '0', saida], { timeout: 30000 })
    return fs.readFileSync(saida)
  })
}

// figurinha "de som": o WhatsApp não aceita som em figurinha de verdade,
// então isso manda um vídeo redondo (nota de vídeo) com o áudio original.
async function paraVideoNota(bufferVideo) {
  return comPastaTemp(async dir => {
    const entrada = path.join(dir, 'in')
    const saida = path.join(dir, 'out.mp4')
    fs.writeFileSync(entrada, bufferVideo)
    await execFileP('ffmpeg', ['-y', '-i', entrada, '-t', '15', '-vf',
      "crop='min(iw,ih)':'min(iw,ih)',scale=240:240", '-c:v', 'libx264', '-preset', 'veryfast',
      '-c:a', 'aac', '-b:a', '64k', saida], { timeout: 60000 })
    return fs.readFileSync(saida)
  })
}

async function paraVideoNotaDeAudio(bufferAudio) {
  return comPastaTemp(async dir => {
    const entrada = path.join(dir, 'in')
    const saida = path.join(dir, 'out.mp4')
    fs.writeFileSync(entrada, bufferAudio)
    await execFileP('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=240x240', '-i', entrada,
      '-shortest', '-c:v', 'libx264', '-tune', 'stillimage', '-c:a', 'aac', '-b:a', '64k', saida],
      { timeout: 60000 })
    return fs.readFileSync(saida)
  })
}

// ---------- MÚSICA (precisa de "pip install yt-dlp" e ffmpeg) ----------
async function buscarMusica(nome) {
  const { stdout } = await execFileP('yt-dlp',
    ['--no-playlist', '--skip-download', '--print', '%(title)s ||| %(uploader)s', `ytsearch1:${nome}`],
    { timeout: 30000 })
  const [titulo, autor] = stdout.trim().split(' ||| ')
  return { titulo: titulo || nome, autor: autor || '' }
}

// Cache de músicas: se alguém já pediu essa música, manda do disco na hora (sem buscar nem baixar).
const DIR_CACHE_MUSICA = 'cache_musicas'
const ARQ_CACHE_MUSICA = 'cache_musicas.json'
const CACHE_MUSICA_MAX = 300 // máximo de músicas guardadas; as mais antigas (menos usadas) saem
fs.mkdirSync(DIR_CACHE_MUSICA, { recursive: true })
let cacheMusica = {}
try { if (fs.existsSync(ARQ_CACHE_MUSICA)) cacheMusica = JSON.parse(fs.readFileSync(ARQ_CACHE_MUSICA, 'utf8')) } catch { cacheMusica = {} }
const salvarCacheMusica = () => fs.writeFileSync(ARQ_CACHE_MUSICA, JSON.stringify(cacheMusica))
const chaveMusica = nome => limpar(nome).replace(/\s+/g, ' ').trim()

function lerCacheMusica(chave) {
  const item = cacheMusica[chave]
  if (!item) return null
  const arquivo = path.join(DIR_CACHE_MUSICA, item.arquivo)
  if (!fs.existsSync(arquivo)) { delete cacheMusica[chave]; salvarCacheMusica(); return null }
  item.usado = Date.now(); salvarCacheMusica()
  return { titulo: item.titulo, autor: item.autor, arquivo }
}

function guardarCacheMusica(chave, dados, audioBuf) {
  const nomeArq = crypto.createHash('md5').update(chave).digest('hex') + '.mp3'
  fs.writeFileSync(path.join(DIR_CACHE_MUSICA, nomeArq), audioBuf)
  cacheMusica[chave] = { titulo: dados.titulo, autor: dados.autor, arquivo: nomeArq, usado: Date.now() }
  const chaves = Object.keys(cacheMusica)
  if (chaves.length > CACHE_MUSICA_MAX) {
    chaves.sort((a, b) => cacheMusica[a].usado - cacheMusica[b].usado)
    for (const k of chaves.slice(0, chaves.length - CACHE_MUSICA_MAX)) {
      try { fs.unlinkSync(path.join(DIR_CACHE_MUSICA, cacheMusica[k].arquivo)) } catch {}
      delete cacheMusica[k]
    }
  }
  salvarCacheMusica()
}

async function baixarMusica(nome, dir) {
  const modelo = path.join(dir, 'audio.%(ext)s')
  await execFileP('yt-dlp',
    ['-x', '--audio-format', 'mp3', '--no-playlist', '-o', modelo, `ytsearch1:${nome}`],
    { timeout: 120000 })
  const arquivo = fs.readdirSync(dir).find(f => f.startsWith('audio.'))
  if (!arquivo) throw new Error('arquivo de áudio não foi gerado')
  return fs.readFileSync(path.join(dir, arquivo))
}

// ---------- IA (Gemini — defina a chave lá em cima, em GEMINI_API_KEY) ----------
async function perguntarIA(pergunta) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY não configurada')
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: pergunta }] }] })
  })
  if (!resp.ok) throw new Error(`API respondeu ${resp.status}`)
  const dados = await resp.json()
  const texto = dados?.candidates?.[0]?.content?.parts?.map(p => p.text).join('').trim()
  return texto || '(sem resposta)'
}

// ---------- CONEXÃO POR CÓDIGO DE PAREAMENTO ----------
// Número do WhatsApp da Alana (com DDI, só dígitos). Pode vir da variável NUMERO
// (ex.: NUMERO=5511999999999 npm start) ou ser digitado quando o bot pedir.
// Código fixo de 8 letras/números (opcional). Se vazio, o WhatsApp gera um aleatório.
const CODIGO_PAREAMENTO = (process.env.CODIGO_PAREAMENTO ?? 'BBBBBBBB').toUpperCase()
let numeroPareamento = (process.env.NUMERO || '').replace(/\D/g, '')

function perguntar(texto) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    rl.question(texto, resposta => { rl.close(); resolve(resposta) })
  })
}

async function iniciar() {
  const { state, saveCreds } = await useMultiFileAuthState('sessao')
  const { version } = await fetchLatestBaileysVersion()

  // Só precisa do número quando ainda não existe sessão pareada.
  if (!state.creds.registered && !numeroPareamento) {
    console.log('\nDigite o número do WhatsApp com DDI e DDD, só números (ex.: 5511999999999)')
    numeroPareamento = (await perguntar('Número: ')).replace(/\D/g, '')
    if (numeroPareamento.length < 10) {
      numeroPareamento = ''
      throw new Error('Número inválido. Rode de novo e informe com DDI + DDD.')
    }
  }

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['Ubuntu', 'Chrome', '20.0.04']
  })
  sockPainel = sock

  sock.ev.on('creds.update', saveCreds)

  // guarda nome + número dos contatos sincronizados, pra listar no /addpessoa
  const guardarContatos = lista => {
    let mudou = false
    for (const c of (Array.isArray(lista) ? lista : [])) {
      // Em versões recentes do WhatsApp/Baileys o contato pode chegar como LID,
      // com o telefone em phoneNumber, ou com os dois identificadores.
      const idsContato = [c.id, c.phoneNumber, c.lid, c.jid]
        .filter(Boolean)
        .map(normalizarJidContato)
        .filter(Boolean)
      const nome = c.name || c.notify || c.verifiedName || c.pushName
      if (!nome) continue
      for (const id of idsContato) {
        if (contatos[id] !== nome) { contatos[id] = nome; mudou = true }
      }
    }
    if (mudou) salvarContatos()
  }
  // O Baileys também envia a agenda inicial pelo evento contacts.set.
  // Sem esse listener, o painel pode ficar vazio mesmo com o WhatsApp conectado.
  sock.ev.on('contacts.set', ({ contacts: lista = [] } = {}) => guardarContatos(lista))
  sock.ev.on('contacts.upsert', guardarContatos)
  sock.ev.on('contacts.update', guardarContatos)
  // Baileys pode entregar a sincronização inicial do histórico ao parear o aparelho.
  sock.ev.on('messaging-history.set', ({ contacts: lista = [], messages: msgs = [] } = {}) => {
    guardarContatos(lista)
    for (const m of msgs) { registrarMensagemGrupo(m); registrarMensagemPrivada(m) }
  })

  let codigoPedido = false
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    // O evento "qr" indica que o socket está pronto e ainda não pareado:
    // em vez de mostrar o QR, pedimos o código de pareamento.
    if (qr && !codigoPedido && !state.creds.registered && numeroPareamento) {
      codigoPedido = true
      try {
        const codigo = await sock.requestPairingCode(numeroPareamento, CODIGO_PAREAMENTO.length === 8 ? CODIGO_PAREAMENTO : undefined)
        console.log(`\n🔑 Código de pareamento: ${codigo}`)
        console.log('No celular: WhatsApp > Aparelhos conectados > Conectar aparelho > Conectar com número de telefone, e digite o código.\n')
      } catch (e) {
        codigoPedido = false
        console.error('Erro ao pedir código de pareamento:', e.message)
      }
    }
    if (connection === 'open') console.log(`\n✅ ${NOME} conectada com sucesso!`)
    if (connection === 'close') {
      const codigo = lastDisconnect?.error?.output?.statusCode
      if (codigo === DisconnectReason.loggedOut) {
        console.log('❌ Desconectada. Apague a pasta "sessao" e rode de novo.')
      } else {
        console.log('🔄 Reconectando...')
        setTimeout(() => iniciar().catch(console.error), 3000)
      }
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return
    for (const msg of messages) {
      registrarMensagemGrupo(msg)
      registrarMensagemPrivada(msg)
      tratar(sock, msg).catch(e => console.error('Erro:', e.message))
    }
  })
}

// ---------- PAINEL PRIVADO (só o dono, no privado da Alana) ----------
async function painel(sock, msg) {
  const chat = msg.key.remoteJid
  const eu = [sock.user.id, sock.user.lid].filter(Boolean).map(norm)
  const botEhDono = DONO.includes(norm(sock.user.id))
  // bot em outro número: só aceita o dono. Bot no número do dono: só a conversa "você mesmo"
  const permitido = msg.key.fromMe
    ? botEhDono && eu.includes(norm(chat))
    : [chat, msg.key.remoteJidAlt, msg.key.senderPn].map(norm).some(j => DONO.includes(j))
  if (!permitido || enviadas.has(msg.key.id)) return

  const texto = (msg.message.conversation || msg.message.extendedTextMessage?.text || '').trim()
  if (!texto) return
  const [cmd, ...resto] = texto.split(/\s+/)
  const c = cmd.toLowerCase()
  const falar = async text => {
    const m = await sock.sendMessage(chat, { text })
    if (m?.key?.id) enviadas.add(m.key.id)
  }
  const gravar = () => fs.writeFileSync(ARQ_PALAVRAS, JSON.stringify([...extras]))
  const adicionar = entrada => {
    const p = limpar(entrada.trim())
    if (!/^[a-z0-9]{2,30}$/.test(p)) return falar('Mande uma única palavra, sem espaços ou símbolos.')
    extras.add(p)
    gravar()
    return falar(`✅ "${entrada.trim()}" adicionada ao filtro.`)
  }

  if (c === '/adicionar') {
    if (resto.length) return adicionar(resto.join(' '))
    esperando.add(chat)
    return falar('✍️ Pode mandar a palavra. (/cancelar para desistir)')
  }
  if (c === '/cancelar') { esperando.delete(chat); return falar('Cancelado.') }
  if (c === '/palavras') return falar(`Palavras adicionadas: ${[...extras].join(', ') || 'nenhuma'}`)
  if (c === '/remover') {
    const ok = extras.delete(limpar(resto.join(' ')))
    gravar()
    return falar(ok ? '🗑️ Removida.' : 'Não está na sua lista.')
  }
  if (c === '/infratores') {
    const ultimos = registros.slice(-15).reverse()
      .map(r => `• ${r.nome} (${r.numero}) em ${r.horario}: "${r.texto}"`).join('\n')
    return falar(ultimos || 'Ninguém registrado ainda.')
  }
  if (c === '/proibircantor') {
    if (!resto.length) return falar('Use: /proibircantor nome')
    proibidos.cantores.push(resto.join(' ')); salvarProibidos()
    return falar('🚫 Cantor proibido no /play.')
  }
  if (c === '/permitircantor') {
    proibidos.cantores = proibidos.cantores.filter(x => limpar(x) !== limpar(resto.join(' ')))
    salvarProibidos()
    return falar('✅ Liberado.')
  }
  if (c === '/proibirmusica') {
    if (!resto.length) return falar('Use: /proibirmusica nome')
    proibidos.musicas.push(resto.join(' ')); salvarProibidos()
    return falar('🚫 Música proibida no /play.')
  }
  if (c === '/permitirmusica') {
    proibidos.musicas = proibidos.musicas.filter(x => limpar(x) !== limpar(resto.join(' ')))
    salvarProibidos()
    return falar('✅ Liberada.')
  }
  if (c === '/proibidos') {
    return falar(`Cantores proibidos: ${proibidos.cantores.join(', ') || 'nenhum'}\nMúsicas proibidas: ${proibidos.musicas.join(', ') || 'nenhuma'}`)
  }
  if (c === '/usosia') {
    const ultimos = iaLog.slice(-15).reverse()
      .map(r => `• ${r.quem} perguntou "${r.pergunta}" em ${r.horario}`).join('\n')
    return falar(ultimos || 'Nenhum uso ainda.')
  }
  if (c === '/grupos') {
    const todos = await sock.groupFetchAllParticipating()
    const lista = Object.values(todos)
    gruposCache.set(chat, lista)
    const texto2 = lista.map((g, idx) => `${idx + 1}. ${g.subject}`).join('\n')
    return falar(`Grupos:\n${texto2 || 'nenhum'}\nUse /dizer numero mensagem`)
  }
  if (c === '/dizer') {
    const idx = Number(resto[0]) - 1
    const mensagem = resto.slice(1).join(' ')
    const lista = gruposCache.get(chat)
    if (!lista?.[idx]) return falar('Use /grupos primeiro e escolha um número válido.')
    if (!mensagem) return falar('Escreva a mensagem depois do número.')
    let textoFinal = mensagem
    try {
      textoFinal = await perguntarIA(
        `Reescreva a mensagem a seguir de um jeito natural, mantendo o mesmo sentido. Responda só com o texto reescrito, nada mais:\n${mensagem}`)
    } catch (e) { console.error('Erro na IA:', e.message) }
    await sock.sendMessage(lista[idx].id, { text: textoFinal })
    return falar('✅ Enviado.')
  }
  if (c === '/painel') {
    return falar('🔐 *Painel*\n/adicionar\n/palavras\n/remover palavra\n/infratores\n/proibircantor nome\n/permitircantor nome\n/proibirmusica nome\n/permitirmusica nome\n/proibidos\n/usosia\n/grupos\n/dizer numero mensagem')
  }
  if (esperando.has(chat) && !c.startsWith('/')) {
    esperando.delete(chat)
    return adicionar(texto)
  }
}

async function repetir(grupo, qtd, seg, enviar) {
  const envio = { parar: false }
  rodando.set(grupo, envio)
  try {
    for (let i = 0; i < qtd && !envio.parar; i++) {
      if (i) await pausa(seg * 1000)
      if (!envio.parar) await enviar()
    }
  } finally {
    rodando.delete(grupo)
  }
}

async function tratar(sock, msg) {
  const grupo = msg.key.remoteJid
  if (!msg.message || !grupo) return
  if (!grupo.endsWith('@g.us')) return painel(sock, msg)

  if (enviadas.has(msg.key.id)) return
  const info = msg.message.extendedTextMessage
  const texto = (msg.message.conversation || info?.text || '').trim()
  const baixo = texto.toLowerCase()
  const autor = msg.key.fromMe ? norm(sock.user.id) : msg.key.participant
  const numeroAutor = normalizarNumero(
    msg.key.participantAlt || autor?.split('@')[0] || ''
  )
  const estado = estadoModeracao(grupo)
  const autorIds = [autor, msg.key.participantAlt, msg.key.senderPn].filter(Boolean).map(norm)
  const jidAutor = autorIds.find(j => j.includes('@')) || autor
  const estaBloqMsg = !msg.key.fromMe && estado.bloqmsg.some(j => autorIds.includes(norm(j)))
  const chaveSilencio = Object.keys(estado.sile).find(j => autorIds.includes(norm(j)))
  const silenciadoAte = chaveSilencio ? estado.sile[chaveSilencio] : null
  if (!msg.key.fromMe && (estaBloqMsg || (silenciadoAte && silenciadoAte > Date.now()))) {
    try { await sock.sendMessage(grupo, { delete: msg.key }) }
    catch (e) { console.error('Não consegui apagar mensagem moderada:', e.message) }
    if (silenciadoAte && silenciadoAte <= Date.now()) {
      if (chaveSilencio) delete estado.sile[chaveSilencio]; salvarModeracao()
    }
    return
  }
  if (!msg.key.fromMe && usuariosBanidos.has(numeroAutor)) return
  const mandar = async (conteudo, opcoes) => {
    const m = await sock.sendMessage(grupo, conteudo, opcoes)
    if (m?.key?.id) enviadas.add(m.key.id)
  }
  const falar = (text, mentions = []) => mandar({ text, mentions }, { quoted: msg })

  // ---------- FILTRO DE PALAVRÃO ----------
  const falado = texto || msg.message.imageMessage?.caption || msg.message.videoMessage?.caption || ''
  if (filtro.has(grupo) && !msg.key.fromMe && !baixo.startsWith('/') && temPalavrao(falado)) {
    const { participants } = await sock.groupMetadata(grupo)
    const p = achar(participants, autor)
    const meus = [sock.user.id, sock.user.lid].filter(Boolean).map(norm)
    const botAdmin = participants.some(x => x.admin && ids(x).some(i => meus.includes(i)))
    const ehDono = p && [...ids(p), norm(msg.key.participantAlt)].some(j => DONO.includes(j))
    if (p && !ehDono) {
      const numero = [p.phoneNumber, msg.key.participantAlt, p.id]
        .find(j => j?.endsWith('@s.whatsapp.net'))?.split('@')[0] || 'não disponível'
      registros.push({ grupo, nome: msg.pushName || 'sem nome', numero, horario: agora(), texto: falado })
      fs.writeFileSync(ARQ_REGISTROS, JSON.stringify(registros, null, 2))

      // reenvia 3 vezes, no máximo uma rodada a cada 30s por pessoa
      const chave = grupo + p.id
      if (Date.now() - (ultimoReenvio.get(chave) || 0) >= PAUSA_REENVIO) {
        ultimoReenvio.set(chave, Date.now())
        for (let i = 0; i < 3; i++) {
          if (i) await pausa(MIN_SEG * 1000)
          await falar(`📌 @${p.id.split('@')[0]} falou: "${falado}"`, [p.id])
        }
      }

      if (botAdmin && p.admin !== 'superadmin') {
        if (p.admin) {
          const [r] = await sock.groupParticipantsUpdate(grupo, [p.id], 'demote')
          if (r?.status !== '200') return falar('❌ Não consegui tirar o ADM.')
        }
        await falar(`🚫 @${p.id.split('@')[0]} Sem ofensas aqui, seu imundo.`, [p.id])
        const [res] = await sock.groupParticipantsUpdate(grupo, [p.id], 'remove')
        if (res?.status !== '200') await falar('❌ Não consegui remover.')
      }
      return
    }
  }

  // ---------- CHAMADA PARA JOGAR ----------
  const frase = baixo.replace(/[!?. ]+$/, '')
  const convite = convites.get(grupo)
  const aceitou = /^(sim|bora|vamos|vamo|bora jogar|vamos jogar|partiu|br|bora call|bora liga[cç][aã]o)$/.test(frase)
  if (convite && aceitou && Date.now() - convite.hora <= TEMPO_BR && norm(convite.autor) !== norm(autor)) {
    convites.delete(grupo)
    let link = ''
    try {
      if (sock.createCallLink) {
        const token = await sock.createCallLink('audio')
        if (token) link = `https://call.whatsapp.com/voice/${token}`
      }
    } catch (e) { console.log('Link de ligação falhou:', e.message) }
    const aviso = link
      ? `Entrem na ligação: ${link}`
      : 'Toquem no botão de ligação do grupo para começar.'
    return falar(`📞 @${convite.autor.split('@')[0]} e @${autor.split('@')[0]}, bora jogar! ${aviso}`, [convite.autor, autor])
  }
  // convite: o bot só anota e não responde nada
  if (/^(br|br jogar|bora jogar|bora call|bora liga[cç][aã]o)$/.test(frase)) {
    convites.set(grupo, { autor, hora: Date.now() })
    return
  }

  // ---------- CALCULADORA (modo ligado no grupo) ----------
  if (calcativo.has(grupo) && !baixo.startsWith('/')) {
    const resultado = calcular(texto)
    if (resultado) return falar(resultado)
    return
  }

  // ---------- COMANDOS ----------
  const [cmd, ...args] = baixo.replace(/^\/farmar\s+aura\b/, '/farmaraura').split(/\s+/)
  if (!msg.key.fromMe && estado.bloqcmd.some(j => autorIds.includes(norm(j)))) return
  const salvos = (comandos[grupo] ||= {})
  if (!RESERVADOS.includes(cmd) && !Object.hasOwn(salvos, cmd)) return
  registrarUsoComando(msg, cmd, grupo)

  if (cmd === '/ajuda') {
    return falar(`📚 *Ajuda dos comandos*
/menu — mostra todos os comandos disponíveis.
/ban — remove uma pessoa do grupo (ADM).
/addadm — dá administrador a uma pessoa.
/admn — tira o administrador.
/addpessoa — adiciona alguém pelo número.
/criar — cria um comando personalizado.
/apagar — apaga um comando personalizado.
/parar — interrompe um envio em andamento.
/filtro on|off — liga ou desliga o filtro de palavras.
/farmaraura — envia 67 cinco vezes.
/figurinhas qtd segundos — repete uma figurinha respondida.
/fig — transforma uma foto respondida em figurinha.
/figsom — transforma vídeo/áudio respondido em vídeo redondo.
/rep texto qtd — repete um texto.
/calc — liga/desliga a calculadora.
/play música — busca e envia uma música.
/ia pergunta — pergunta à inteligência artificial.
/sile @pessoa 10m — apaga mensagens da pessoa pelo tempo indicado.
/dessile @pessoa — encerra o silenciamento (não pode ser a própria pessoa).
/bloqmsg @pessoa — bloqueia e apaga mensagens; somente o criador da ALANA.
/desbloqmsg @pessoa — remove o bloqueio de mensagens; somente o criador.
/bloqcmd @pessoa — bloqueia os comandos da ALANA; somente o criador.
/desbloqcmd @pessoa — libera os comandos; somente o criador.

Os comandos personalizados aparecem no /menu.`)
  }

  if (cmd === '/menu') {
    const lista = Object.keys(salvos).join(', ') || 'nenhum'
    return falar(`🤖 *${NOME}*\n/ban @pessoa, número ou "todos"\n/addadm @pessoa (dá ADM)\n/admn @pessoa ou número (tira ADM)\n/addpessoa numero (adiciona no grupo)\n/criar /nome quantidade segundos mensagem\n/apagar /nome\n/parar\n/filtro on ou off\n/farmaraura\n/figurinhas quantidade segundos (respondendo uma figurinha)\n/fig (respondendo uma foto)\n/figsom (respondendo um vídeo ou áudio)\n/rep texto quantidade\n/calc (liga/desliga a calculadora)\n/play nome da música\n/ia pergunta\n/sile @pessoa 10m (apaga mensagens por tempo; todos podem usar)\n/dessile @pessoa (retira silêncio; não pode retirar o próprio)\n/bloqmsg @pessoa (bloqueia mensagens; somente criador)\n/desbloqmsg @pessoa (libera mensagens; somente criador)\n/bloqcmd @pessoa (bloqueia comandos; somente criador)\n/desbloqcmd @pessoa (libera comandos; somente criador)\n/ajuda (explica os comandos)\nComandos criados: ${lista}`)
  }

  const { participants } = await sock.groupMetadata(grupo)
  const quem = achar(participants, autor)
  const euIds = [sock.user.id, sock.user.lid].filter(Boolean).map(norm)
  const souEu = p => ids(p).some(i => euIds.includes(i))
  const botAdmin = !!participants.find(souEu)?.admin
  const donoComando = [autor, msg.key.participantAlt, msg.key.senderPn].filter(Boolean).some(j => DONO.includes(norm(j)))
  const alvo = () => {
    const citado = idMencionado(msg)
    if (citado) return achar(participants, citado)?.id || citado
    const numero = (args[0] || '').replace(/[^0-9]/g, '')
    if (!numero) return null
    const p = participants.find(x => ids(x).some(j => normalizarNumero(j) === numero))
    return p?.id || `${numero}@s.whatsapp.net`
  }
  if (cmd === '/sile') {
    const alvoJid = alvo()
    const dur = (args[1] || '10m').match(/^(\d+)(s|m|h|d)$/i)
    if (!alvoJid || !dur) return falar('Use: /sile @pessoa 10m (s, m, h ou d).')
    const mult = { s:1000, m:60000, h:3600000, d:86400000 }[dur[2].toLowerCase()]
    estado.sile[alvoJid] = Date.now() + Number(dur[1]) * mult
    salvarModeracao()
    return falar(`🔇 Silenciamento ativado por ${dur[1]}${dur[2]}.`)
  }
  if (cmd === '/dessile') {
    const alvoJid = alvo()
    if (!alvoJid) return falar('Mencione a pessoa: /dessile @pessoa')
    if ([alvoJid, ...ids(achar(participants, alvoJid) || {})].some(j => autorIds.includes(norm(j)))) return falar('Você não pode retirar seu próprio silenciamento.')
    delete estado.sile[alvoJid]; salvarModeracao()
    return falar('🔊 Silenciamento removido.')
  }
  if (['/bloqmsg','/desbloqmsg','/bloqcmd','/desbloqcmd'].includes(cmd)) {
    if (!donoComando) return falar('⛔ Somente o criador da ALANA pode usar esse comando.')
    const alvoJid = alvo()
    if (!alvoJid) return falar(`Use: ${cmd} @pessoa`)
    const campo = cmd.endsWith('msg') ? 'bloqmsg' : 'bloqcmd'
    const remover = cmd.startsWith('/des')
    estado[campo] = estado[campo].filter(j => norm(j) !== norm(alvoJid))
    if (!remover) estado[campo].push(alvoJid)
    salvarModeracao()
    return falar(remover ? '✅ Bloqueio removido.' : (campo === 'bloqmsg' ? '🚫 Mensagens serão apagadas.' : '🚫 Comandos da ALANA bloqueados.'))
  }


  // ---------- COMANDOS PÚBLICOS (qualquer pessoa do grupo) ----------
  if (cmd === '/painelmeu') {
    const ehDonoAqui = [norm(autor), norm(msg.key.participantAlt)].some(j => DONO.includes(j))
    if (!ehDonoAqui) return
    const meta = await sock.groupMetadata(grupo).catch(() => null)
    const texto4 = `🔐 *Painel — ${meta?.subject || 'este grupo'}*\n/adicionar\n/palavras\n/remover palavra\n/infratores\n/proibircantor nome\n/permitircantor nome\n/proibirmusica nome\n/permitirmusica nome\n/proibidos\n/usosia\n/grupos\n/dizer numero mensagem`
    await sock.sendMessage(autor, { text: texto4 })
    return
  }

  if (cmd === '/rep') {
    const m = texto.match(/^\S+\s+(\S+)\s+(\d+)$/)
    if (!m) return falar('Use: /rep texto quantidade\nEx.: /rep oi 5')
    const [, pedaco, qtdStr] = m
    const qtd = Number(qtdStr)
    if (qtd < 1 || qtd > 50) return falar('A quantidade vai de 1 a 50.')
    if (pedaco.length * qtd > 1000) return falar('Resultado grande demais.')
    return falar(`🤖 *${NOME}*: ${pedaco.repeat(qtd)}`)
  }

  if (cmd === '/calc') {
    if (calcativo.has(grupo)) { calcativo.delete(grupo); return falar('🧮 Calculadora desligada.') }
    calcativo.add(grupo)
    return falar('🧮 Calculadora ligada! Mande as contas, tipo 2+2*5.\nEnvie /calc de novo para desligar.')
  }

  if (cmd === '/fig') {
    const imagem = info?.contextInfo?.quotedMessage?.imageMessage
    if (!imagem) return falar('Responda uma foto com /fig')
    let bufferImg
    try {
      bufferImg = await downloadMediaMessage({ key: msg.key, message: { imageMessage: imagem } }, 'buffer', {})
    } catch { return falar('Não consegui baixar a foto.') }
    try {
      const figurinha = await paraFigurinha(bufferImg)
      return mandar({ sticker: figurinha })
    } catch (e) {
      console.error('Erro no /fig:', e.message)
      return falar('❌ Não consegui converter. Confira se o ffmpeg está instalado (pkg install ffmpeg).')
    }
  }

  if (cmd === '/figsom') {
    const citada = info?.contextInfo?.quotedMessage
    const video = citada?.videoMessage
    const audio = citada?.audioMessage
    if (!video && !audio) return falar('Responda um vídeo ou áudio com /figsom')
    try {
      const bufferMidia = await downloadMediaMessage(
        { key: msg.key, message: video ? { videoMessage: video } : { audioMessage: audio } }, 'buffer', {})
      const videoNota = video ? await paraVideoNota(bufferMidia) : await paraVideoNotaDeAudio(bufferMidia)
      return mandar({ video: videoNota, ptv: true })
    } catch (e) {
      console.error('Erro no /figsom:', e.message)
      return falar('❌ Não consegui converter. Confira se o ffmpeg está instalado (pkg install ffmpeg).\nObs.: figurinha de verdade não tem som no WhatsApp — isso manda um vídeo redondo com som.')
    }
  }

  if (cmd === '/play') {
    const pedido = texto.replace(/^\S+\s*/, '').trim()
    if (!pedido) return falar('Use: /play nome da música')
    const chave = chaveMusica(pedido)

    // 1) Já foi pedida antes? Manda direto do cache, na hora.
    const guardada = lerCacheMusica(chave)
    if (guardada) {
      if (bloqueado(`${guardada.titulo} ${guardada.autor}`)) return falar('🚫 Essa música ou artista está proibido aqui.')
      try {
        return mandar({ audio: fs.readFileSync(guardada.arquivo), mimetype: 'audio/mpeg', fileName: `${guardada.titulo}.mp3` })
      } catch (e) { console.error('Erro ao ler cache da música:', e.message) }
    }

    // 2) Primeira vez: busca, baixa e guarda no cache.
    let dados
    try { dados = await buscarMusica(pedido) }
    catch (e) {
      console.error('Erro na busca:', e.message)
      return falar('❌ Não consegui buscar. Confira se o yt-dlp está instalado (pip install yt-dlp).')
    }
    if (bloqueado(`${dados.titulo} ${dados.autor}`)) return falar('🚫 Essa música ou artista está proibido aqui.')
    try {
      const audioBuf = await comPastaTemp(dir => baixarMusica(pedido, dir))
      try { guardarCacheMusica(chave, dados, audioBuf) } catch (e) { console.error('Erro ao guardar no cache:', e.message) }
      return mandar({ audio: audioBuf, mimetype: 'audio/mpeg', fileName: `${dados.titulo}.mp3` })
    } catch (e) {
      console.error('Erro no download:', e.message)
      return falar('❌ Não consegui baixar essa música.')
    }
  }

  if (cmd === '/ia') {
    const pergunta = texto.replace(/^\S+\s*/, '').trim()
    if (!pergunta) return falar('Use: /ia sua pergunta')
    let resposta
    try { resposta = await perguntarIA(pergunta) }
    catch (e) { console.error('Erro na IA:', e.message); return falar('❌ Não consegui responder agora (configure a GEMINI_API_KEY no início do index.js).') }
    iaLog.push({ quem: msg.pushName || autor.split('@')[0], pergunta, horario: agora(), grupo })
    fs.writeFileSync(ARQ_IA_LOG, JSON.stringify(iaLog, null, 2))
    await mandar({ text: resposta })   // sem "quoted", pra não apontar quem perguntou
    if (botAdmin) { try { await sock.sendMessage(grupo, { delete: msg.key }) } catch {} }
    return
  }

  // ---------- A PARTIR DAQUI, SÓ ADMINISTRADORES ----------
  const donoNoFiltro = cmd === '/filtro' &&
    [norm(autor), norm(msg.key.participantAlt), ...(quem ? ids(quem) : [])].some(j => DONO.includes(j))
  if (!msg.key.fromMe && !quem?.admin && !donoNoFiltro) return falar('⛔ Só administradores.')

  if (cmd === '/addpessoa') {
    if (!botAdmin) return falar('⚠️ Preciso ser administradora do grupo.')
    const numeroBruto = args[0]
    if (!numeroBruto) {
      const lista = Object.entries(contatos).slice(0, 30)
        .map(([jid, nome], idx) => `${idx + 1}. ${nome} — ${jid.split('@')[0]}`).join('\n')
      return falar(`Use: /addpessoa numero (com DDI, ex.: 5511999999999)\n\nContatos conhecidos:\n${lista || 'nenhum salvo ainda — a Alana aprende os contatos aos poucos, conforme eles aparecem em conversas'}`)
    }
    const numero = numeroBruto.replace(/\D/g, '')
    if (numero.length < 10) return falar('Número inválido. Use o formato com DDI, ex.: 5511999999999')
    const jidAlvo = `${numero}@s.whatsapp.net`
    const [res] = await sock.groupParticipantsUpdate(grupo, [jidAlvo], 'add')
    if (res?.status === '200') return falar('✅ Pessoa adicionada!')
    try {
      const codigo = await sock.groupInviteCode(grupo)
      return falar(`⚠️ O WhatsApp não deixou adicionar direto (normalmente é a privacidade da pessoa). Manda esse link pra ela:\nhttps://chat.whatsapp.com/${codigo}`)
    } catch {
      return falar('❌ O WhatsApp recusou adicionar e não consegui gerar o link de convite.')
    }
  }

  if (cmd === '/filtro') {
    if (!['on', 'off'].includes(args[0])) {
      return falar(`Filtro ${filtro.has(grupo) ? 'ligado' : 'desligado'}. Use /filtro on ou /filtro off`)
    }
    if (args[0] === 'on') filtro.add(grupo)
    else filtro.delete(grupo)
    fs.writeFileSync(ARQ_FILTRO, JSON.stringify([...filtro]))
    return falar(args[0] === 'on' ? '🚫 Filtro de palavrão ligado.' : '✅ Filtro desligado.')
  }

  // ---------- MENSAGENS REPETIDAS ----------
  if (cmd === '/parar') {
    const envio = rodando.get(grupo)
    if (!envio) return falar('Nada sendo enviado.')
    envio.parar = true
    return falar('🛑 Envio parado.')
  }

  if (cmd === '/criar') {
    const m = texto.match(/^\S+\s+(\/[^\s/]+)\s+(\d+)\s+(\d+)\s+([\s\S]+)$/)
    if (!m) return falar('Use: /criar /nome quantidade segundos mensagem\nEx.: /criar /oi 10 2 oi')
    const nome = m[1].toLowerCase()
    const qtd = Number(m[2])
    const seg = Number(m[3])
    const conteudo = m[4].trim()
    if (RESERVADOS.includes(nome)) return falar('Esse nome já é usado pelo bot.')
    if (qtd < 1 || qtd > MAX_MSGS) return falar(`A quantidade vai de 1 a ${MAX_MSGS}.`)
    if (seg < MIN_SEG || seg > MAX_SEG) return falar(`O intervalo vai de ${MIN_SEG} a ${MAX_SEG} segundos.`)
    if (conteudo.startsWith('/')) return falar('A mensagem não pode começar com /')
    salvos[nome] = { qtd, seg, texto: conteudo }
    salvar()
    return falar(`✅ Criado! Envie ${nome} para usar.`)
  }

  if (cmd === '/apagar') {
    const nome = args[0]?.startsWith('/') ? args[0] : `/${args[0]}`
    if (!Object.hasOwn(salvos, nome)) return falar('Comando não encontrado.')
    delete salvos[nome]
    salvar()
    return falar('🗑️ Apagado.')
  }

  // prefixo que deixa claro que é a Alana mandando e quem pediu (ninguém acha que foi você digitando)
  const prefixo = `🤖 *${NOME}* (a pedido de @${autor.split('@')[0]}):\n`

  if (Object.hasOwn(salvos, cmd)) {
    if (rodando.has(grupo)) return falar('Já tem um envio em andamento. Use /parar.')
    const { qtd, seg, texto: conteudo } = salvos[cmd]
    return repetir(grupo, qtd, seg, () => mandar({ text: prefixo + conteudo, mentions: [autor] }, { quoted: msg }))
  }

  if (cmd === '/farmaraura') {
    if (rodando.has(grupo)) return falar('Já tem um envio em andamento. Use /parar.')
    return repetir(grupo, 5, MIN_SEG, () => mandar({ text: prefixo + '67', mentions: [autor] }, { quoted: msg }))
  }

  if (cmd === '/figurinhas') {
    const citada = info?.contextInfo?.quotedMessage?.stickerMessage
    const qtd = Number(args[0])
    const seg = Number(args[1])
    if (!citada || !Number.isInteger(qtd) || !Number.isInteger(seg)) {
      return falar('Responda uma figurinha com: /figurinhas quantidade segundos\nEx.: /figurinhas 5 2')
    }
    if (qtd < 1 || qtd > MAX_MSGS) return falar(`A quantidade vai de 1 a ${MAX_MSGS}.`)
    if (seg < MIN_SEG || seg > MAX_SEG) return falar(`O intervalo vai de ${MIN_SEG} a ${MAX_SEG} segundos.`)
    if (rodando.has(grupo)) return falar('Já tem um envio em andamento. Use /parar.')
    const figurinha = await downloadMediaMessage(
      { key: msg.key, message: { stickerMessage: citada } }, 'buffer', {})
    if (rodando.has(grupo)) return falar('Já tem um envio em andamento. Use /parar.')
    return repetir(grupo, qtd, seg, () => mandar({ sticker: figurinha }))
  }

  if (!participants.find(souEu)?.admin) return falar('⚠️ Preciso ser administradora do grupo.')

  const ctx = info?.contextInfo
  let alvos = ctx?.mentionedJid?.length ? ctx.mentionedJid : ctx?.participant ? [ctx.participant] : []

  // "/ban numero" ou "/admn numero", usando a lista numerada que a Alana acabou de mostrar
  if (!alvos.length && /^\d+$/.test(args[0] || '') && (cmd === '/ban' || cmd === '/admn')) {
    const alvo = listaNumerada.get(grupo)?.[Number(args[0]) - 1]
    if (alvo) alvos = [alvo]
  }

  if (cmd === '/ban' && args[0] === 'todos') {
    // ação destrutiva: só o criador do grupo ou o próprio número do bot
    if (!msg.key.fromMe && quem?.admin !== 'superadmin') {
      return falar('⛔ Só o criador do grupo pode usar /ban todos.')
    }
    const chave = grupo + norm(autor)
    if (args[1] !== 'confirmar') {
      confirmacoes.set(chave, Date.now())
      return falar('⚠️ Isso remove todos os membros que não são ADM. Envie */ban todos confirmar* em 30 segundos.')
    }
    const pedido = confirmacoes.get(chave)
    confirmacoes.delete(chave)
    if (!pedido || Date.now() - pedido > TEMPO_CONFIRMA) return falar('⌛ Envie /ban todos primeiro.')

    const lista = participants.filter(p => !p.admin && !souEu(p)).map(p => p.id)
    let removidos = 0
    for (let i = 0; i < lista.length; i += 5) {
      const res = await sock.groupParticipantsUpdate(grupo, lista.slice(i, i + 5), 'remove')
      removidos += res.filter(r => r.status === '200').length
      await pausa(3000)
    }
    return falar(`✅ Removidos: ${removidos} de ${lista.length}.`)
  }

  if (!alvos.length) {
    const lista = participants.filter(p => !p.admin && !souEu(p))
    listaNumerada.set(grupo, lista.map(p => p.id))
    const texto5 = lista.map((p, idx) => `${idx + 1}. @${p.id.split('@')[0]}`).join('\n')
    return mandar(
      { text: `Marque a pessoa, responda a mensagem dela, ou escolha um número da lista com ${cmd} número:\n\n${texto5 || 'ninguém disponível'}`, mentions: lista.map(p => p.id) },
      { quoted: msg }
    )
  }

  for (const alvo of alvos) {
    const p = achar(participants, alvo)
    if (!p) { await falar('Pessoa não encontrada no grupo.'); continue }
    if (cmd === '/addadm') {
      if (p.admin) { await falar('Essa pessoa já é ADM.'); continue }
      const [r] = await sock.groupParticipantsUpdate(grupo, [p.id], 'promote')
      await falar(r?.status === '200' ? '✅ Agora é ADM!' : '❌ O WhatsApp recusou a ação.')
      continue
    }
    if (souEu(p) || p.admin === 'superadmin') { await falar('Não faço isso comigo nem com o criador.'); continue }
    if (cmd === '/ban' && p.admin) { await falar('Essa pessoa é ADM. Use /admn antes.'); continue }
    if (cmd === '/admn' && !p.admin) { await falar('Essa pessoa não é ADM.'); continue }
    const [res] = await sock.groupParticipantsUpdate(grupo, [p.id], cmd === '/ban' ? 'remove' : 'demote')
    await falar(res?.status === '200' ? '✅ Feito!' : '❌ O WhatsApp recusou a ação.')
  }
}


// ---------- PAINEL WEB PRIVADO (localhost:3000) ----------
const PAINEL_PORTA = Number(process.env.PAINEL_PORTA || 3000)
const PAINEL_SENHA = process.env.PANEL_PASSWORD || 'alvarengsx777'
const sessoesWeb = new Map()

const paginaPainel = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ALANA • Control Center</title>
<style>
:root{color-scheme:dark;font-family:Inter,system-ui,Arial}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 15% 0%,#32145b 0,transparent 42%),#090910;color:#f5f1ff;min-height:100vh}main{max-width:1180px;margin:auto;padding:20px}.top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}.brand{font-size:26px;font-weight:900;letter-spacing:2px}.brand span{color:#b77aff;text-shadow:0 0 18px #9b4dff}.muted{color:#aaa2bb;font-size:13px}.card{background:linear-gradient(145deg,#191324,#11101a);border:1px solid #63359a;border-radius:18px;padding:17px;margin:12px 0;box-shadow:0 0 22px #7c35a51c}.layout{display:grid;grid-template-columns:290px 1fr;gap:14px}.list{max-height:66vh;overflow:auto}.entry{display:block;width:100%;text-align:left;background:#21182e;border:1px solid #49305f;margin:7px 0;padding:12px;border-radius:12px;color:#fff;cursor:pointer}.entry.active,.entry:hover{border-color:#c17aff;box-shadow:0 0 14px #9a48e955}.entry small{display:block;color:#a99ab9;margin-top:4px}input,textarea,button{font:inherit;border-radius:11px;padding:11px;border:1px solid #583b70;background:#0e0c15;color:#fff}input,textarea{width:100%;margin:6px 0 10px}button{cursor:pointer;background:linear-gradient(90deg,#7134b4,#a34fe0);border:0;font-weight:700}.alt{background:#32243f}.danger{background:#9e315f}.row{display:flex;gap:8px}.row input{flex:1;min-width:0}.chathead{display:flex;justify-content:space-between;align-items:center;gap:10px}.messages{height:48vh;min-height:260px;overflow:auto;background:#0c0a12;border:1px solid #38264b;border-radius:14px;padding:12px}.bubble{max-width:88%;background:#21182d;border:1px solid #47305d;border-radius:12px;padding:9px 11px;margin:8px 0}.bubble.me{margin-left:auto;background:#39204f}.bubble b{display:block;color:#d5aaff;font-size:12px}.bubble time{display:block;color:#92869e;font-size:10px;margin-top:5px}.toolbar{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}.toolbar button{padding:8px 11px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px}.cmd{text-align:left;background:#251a32;border:1px solid #553773}.cmd b{display:block;color:#d8adff} .status{color:#c9a8f5;min-height:20px}.statsgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}.statsgrid>div{background:#100d17;border:1px solid #38264b;border-radius:12px;padding:10px}.statsgrid h4{margin:4px 0 10px;color:#d8adff}.statrow{padding:7px 4px;border-bottom:1px solid #38264b}.statrow small{display:block;color:#a99bb5}#app{display:none}.hidden{display:none!important}@media(max-width:720px){main{padding:12px}.layout{grid-template-columns:1fr}.list{max-height:30vh}.messages{height:42vh}.brand{font-size:22px}}
</style></head><body><main>
<div class="top"><div><div class="brand">ALANA <span>CONTROL</span></div><div class="muted">Gamer dashboard • neon purple edition</div></div><div class="muted">● PAINEL PRIVADO</div></div>
<section id="login" class="card"><h2>🔐 Acesso administrativo</h2><form id="loginForm"><input id="senha" type="password" placeholder="Senha do painel" required><button>Entrar</button></form><div id="loginMsg" class="status"></div></section>
<div id="app"><section class="card"><h3>📱 Minha conta WhatsApp</h3><div id="myNumber" class="status">Carregando número...</div></section>
<section id="tab-chats" class="layout"><div class="card"><h3>Conversas</h3><input id="searchChat" placeholder="Pesquisar contato ou grupo"><div class="toolbar"><button id="showGroups">Grupos</button><button class="alt" id="showContacts">Contatos</button></div><form id="addContactForm"><h4>➕ Adicionar contato</h4><input id="newContactName" placeholder="Nome salvo (ex.: Maria)" required><input id="newContactNumber" type="tel" inputmode="tel" placeholder="Número com DDI (ex.: +55 11 99999-9999)" required><button type="submit">Verificar e adicionar contato</button><div id="contactVerify" class="status" aria-live="polite"></div></form><div id="chatList" class="list"></div></div>
<div class="card"><div class="chathead"><div><h3 id="chatTitle">Selecione uma conversa</h3><div class="muted" id="chatSub">Histórico das últimas 5 horas</div></div><button class="alt" id="refresh">Atualizar</button></div><div id="messages" class="messages"><div class="muted">Escolha um grupo para visualizar as mensagens recentes.</div></div><div id="groupTools" class="hidden"><div class="toolbar" id="quickCommands"></div></div><div id="contactNote" class="muted hidden">Contato individual selecionado.</div><textarea id="messageText" rows="2" placeholder="Digite uma mensagem ou comando..."></textarea><div class="toolbar"><button id="sendMessage">Enviar mensagem</button><button class="danger" id="removeSelected">Excluir contato / sair do grupo</button></div><div class="muted">Excluir contato remove-o da lista local do bot. Em grupos, a ação faz o bot sair do grupo.</div></div></section>
<section id="tab-words" class="card"><h3>🔤 Palavras proibidas</h3><form id="addWord" class="row"><input id="word" placeholder="Nova palavra" required><button>Adicionar</button></form><div id="words"></div></section>
<section id="tab-ban" class="card"><h3>🚫 Bloquear uso do bot</h3><form id="banUser" class="row"><input id="phone" placeholder="Número com DDI" required><button class="danger">Bloquear</button></form><div id="banned"></div></section>
<section id="tab-help" class="card"><h3>🤖 Assistente de comandos</h3><div class="muted">Toque em um comando existente para preencher a caixa de mensagem. Depois, aperte Enviar mensagem.</div><div class="grid" id="commands"></div><input id="commandInput" placeholder="Comando selecionado"><button class="alt" id="copyCommand">Copiar</button></section>
<section id="tab-stats" class="card"><h3>📊 Estatísticas de uso do bot</h3><div class="muted">Mostra nomes salvos/nomes de perfil, nunca números de telefone. Os dados começam a contar após instalar esta versão.</div><button class="alt" id="refreshStats">Atualizar estatísticas</button><div class="statsgrid"><div><h4>🏆 Quem mais usa</h4><div id="usersMost"></div></div><div><h4>🐢 Quem menos usa</h4><div id="usersLeast"></div></div><div><h4>🔥 Comandos mais usados</h4><div id="commandsMost"></div></div><div><h4>🧊 Comandos menos usados</h4><div id="commandsLeast"></div></div></div><h4>📋 Comandos usados por cada pessoa</h4><div id="usersCommands"></div></section>
<div id="status" class="status"></div></div></main>
<script>
const $=id=>document.getElementById(id);let chats=[],selected=null,kind='group';
async function api(url,body){const r=await fetch(url,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});const d=await r.json();if(!r.ok)throw Error(d.error||'Erro');return d}function msg(t){$('status').textContent=t}
async function carregar(){const d=await api('/api/data');$('login').classList.add('hidden');$('app').style.display='block';chats=[...d.groups,...d.contacts];renderChats();renderWords(d.words);renderBanned(d.banned);renderCommands(d.commands);renderStats(d.stats);$('myNumber').textContent=d.myNumber?'Número conectado: +'+d.myNumber:'WhatsApp não conectado.'}
function renderChats(){const q=$('searchChat').value.toLowerCase();$('chatList').innerHTML='';const lista=chats.filter(c=>c.type===kind&&(c.name+' '+c.id).toLowerCase().includes(q));if(!lista.length){const vazio=document.createElement('div');vazio.className='muted';vazio.textContent=kind==='group'?'Nenhum grupo encontrado. Confirme se o WhatsApp está conectado e toque em Atualizar.':'Nenhum contato sincronizado ainda. O bot adiciona contatos conforme o WhatsApp sincroniza a agenda ou recebe mensagens.';$('chatList').append(vazio);return}lista.forEach(c=>{const b=document.createElement('button');b.className='entry'+(selected?.id===c.id?' active':'');b.innerHTML='';const t=document.createElement('span');t.textContent=(c.type==='group'?'👥 ':'👤 ')+c.name;const sm=document.createElement('small');sm.textContent=c.type==='group'?'Grupo • comandos disponíveis':'Contato • mensagem direta';b.append(t,sm);b.onclick=()=>selectChat(c);$('chatList').append(b)})}
async function selectChat(c){selected=c;renderChats();$('chatTitle').textContent=c.name;$('chatSub').textContent=c.type==='group'?'Mensagens recebidas nas últimas 5 horas':'Contato individual';$('groupTools').classList.toggle('hidden',c.type!=='group');$('contactNote').classList.toggle('hidden',c.type==='group');$('messages').innerHTML='<div class="muted">Carregando conversa...</div>';await loadMessages()}
async function loadMessages(){if(!selected)return;try{const rota=selected.type==='group'?'/api/group/messages?id=':'/api/chat/messages?id=';const d=await api(rota+encodeURIComponent(selected.id));$('messages').innerHTML='';if(!d.messages.length){$('messages').innerHTML='<div class="muted">Nenhuma mensagem registrada nas últimas 5 horas. O painel registra mensagens enquanto o bot estiver conectado; o histórico antigo depende da sincronização do WhatsApp.</div>';return}d.messages.forEach(m=>{const e=document.createElement('div');e.className='bubble'+(m.fromMe?' me':'');const b=document.createElement('b');b.textContent=m.name || (m.fromMe?'Você':'Contato');const t=document.createElement('div');t.textContent=m.text;const tm=document.createElement('time');tm.textContent=new Date(m.timestamp).toLocaleString('pt-BR');e.append(b,t,tm);$('messages').append(e)});$('messages').scrollTop=$('messages').scrollHeight}catch(e){msg(e.message)}}
function renderWords(words){$('words').innerHTML='';words.forEach(w=>{const e=document.createElement('div');e.className='entry';const t=document.createElement('span');t.textContent=w;const b=document.createElement('button');b.className='danger';b.textContent='Remover';b.onclick=async()=>{await api('/api/word/remove',{word:w});carregar()};e.append(t,b);$('words').append(e)})}
function renderBanned(list){$('banned').innerHTML='';list.forEach(n=>{const e=document.createElement('div');e.className='entry';e.textContent=n+' ';const b=document.createElement('button');b.className='alt';b.textContent='Liberar';b.onclick=async()=>{await api('/api/user/unban',{number:n});carregar()};e.append(b);$('banned').append(e)})}
function renderCommands(list){$('commands').innerHTML='';$('quickCommands').innerHTML='';list.forEach(c=>{const b=document.createElement('button');b.className='cmd';const title=document.createElement('b');title.textContent=c.name;const desc=document.createElement('small');desc.textContent=c.description;b.append(title,desc);b.onclick=()=>{$('commandInput').value=c.example;$('messageText').value=c.example;msg('Comando preenchido. Selecione um grupo para enviar.')};$('commands').append(b);const q=document.createElement('button');q.className='alt';q.textContent=c.name;q.title=c.description;q.onclick=()=>{$('messageText').value=c.example;$('messageText').focus();msg('Comando '+c.name+' preenchido. Aperte Enviar mensagem quando quiser.')};$('quickCommands').append(q)})}
function preencherListaStats(id,lista,formatar){const el=$(id);el.innerHTML='';if(!lista?.length){el.textContent='Ainda sem dados.';return}lista.forEach((item,i)=>{const row=document.createElement('div');row.className='statrow';row.textContent=(i+1)+'. '+formatar(item);el.append(row)})}
function renderStats(s){if(!s)return;preencherListaStats('usersMost',s.usersMost,u=>u.name+' — '+u.total+' uso(s)');preencherListaStats('usersLeast',s.usersLeast,u=>u.name+' — '+u.total+' uso(s)');preencherListaStats('commandsMost',s.commandsMost,c=>c.name+' — '+c.total+' uso(s)');preencherListaStats('commandsLeast',s.commandsLeast,c=>c.name+' — '+c.total+' uso(s)');const el=$('usersCommands');el.innerHTML='';(s.users||[]).sort((a,b)=>b.total-a.total).forEach(u=>{const row=document.createElement('div');row.className='entry';const title=document.createElement('b');title.textContent=u.name+' — '+u.total+' uso(s)';const detail=document.createElement('small');detail.textContent=Object.entries(u.commands||{}).sort((a,b)=>b[1]-a[1]).map(([c,n])=>c+': '+n).join(' • ')||'Nenhum comando';row.append(title,detail);el.append(row)});if(!el.children.length)el.textContent='Ainda sem dados.'}
$('loginForm').onsubmit=async e=>{e.preventDefault();try{await api('/api/login',{password:$('senha').value});await carregar()}catch(e){$('loginMsg').textContent=e.message}};
$('refreshStats').onclick=async()=>{try{const d=await api('/api/data');renderStats(d.stats);msg('Estatísticas atualizadas.')}catch(e){msg(e.message)}};$('showGroups').onclick=()=>{kind='group';renderChats()};$('showContacts').onclick=()=>{kind='contact';renderChats()};$('searchChat').oninput=renderChats;$('refresh').onclick=async()=>{try{const atual=await api('/api/data');chats=[...atual.groups,...atual.contacts];$('myNumber').textContent=atual.myNumber?'Número conectado: +'+atual.myNumber:'WhatsApp não conectado.';renderChats();if(selected)await loadMessages();msg('Lista de contatos e grupos atualizada.')}catch(e){msg(e.message)}};
$('addContactForm').onsubmit=async e=>{e.preventDefault();const name=$('newContactName').value.trim(),number=$('newContactNumber').value.trim();$('contactVerify').textContent='Verificando se o número tem WhatsApp...';try{const result=await api('/api/contact/add',{name,number});$('contactVerify').textContent='✅ Contato verificado: '+result.name+' — '+result.displayNumber+' (WhatsApp encontrado).';$('newContactName').value='';$('newContactNumber').value='';const atual=await api('/api/data');chats=[...atual.groups,...atual.contacts];kind='contact';renderChats();const salvo=chats.find(c=>c.type==='contact'&&c.id===result.id);if(salvo)selectChat(salvo)}catch(err){$('contactVerify').textContent='❌ '+err.message}};
$('addWord').onsubmit=async e=>{e.preventDefault();try{await api('/api/word/add',{word:$('word').value});$('word').value='';carregar()}catch(e){msg(e.message)}};$('banUser').onsubmit=async e=>{e.preventDefault();try{await api('/api/user/ban',{number:$('phone').value});$('phone').value='';carregar()}catch(e){msg(e.message)}};
$('sendMessage').onclick=async()=>{if(!selected)return msg('Selecione um contato ou grupo.');const text=$('messageText').value.trim();if(!text)return;try{await api('/api/chat/send',{id:selected.id,type:selected.type,text});$('messageText').value='';msg('Mensagem enviada.');await loadMessages()}catch(e){msg(e.message)}};
$('removeSelected').onclick=async()=>{if(!selected)return msg('Selecione um contato ou grupo.');const acao=selected.type==='group'?'fazer o bot sair deste grupo':'remover este contato da lista local do bot';if(!confirm('Confirmar: '+acao+'?'))return;try{await api('/api/chat/remove',{id:selected.id,type:selected.type});msg(selected.type==='group'?'O bot saiu do grupo.':'Contato removido da lista local.');selected=null;await carregar()}catch(e){msg(e.message)}};$('copyCommand').onclick=async()=>{await navigator.clipboard.writeText($('commandInput').value);msg('Comando copiado.')};
setInterval(()=>{if(selected)loadMessages()},15000);api('/api/data').then(carregar).catch(()=>{});
</script></body></html>`

function enviarJson(res, status, dados, extra = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra })
  res.end(JSON.stringify(dados))
}
function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', parte => { body += parte; if (body.length > 10000) reject(new Error('Requisição muito grande.')) })
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}) } catch { reject(new Error('JSON inválido.')) }
    })
    req.on('error', reject)
  })
}
function sessaoValida(req) {
  const cookie = req.headers.cookie || ''
  const token = cookie.split(';').map(x => x.trim()).find(x => x.startsWith('alana_session='))?.split('=')[1]
  const criadaEm = token ? sessoesWeb.get(token) : undefined
  if (!criadaEm) return false
  if (Date.now() - criadaEm > 12 * 60 * 60 * 1000) { sessoesWeb.delete(token); return false }
  return true
}
const comandosAjuda = [
  ['/menu','Lista os comandos do bot.','/menu'], ['/ban','Remove uma pessoa do grupo.','/ban '],
  ['/addadm','Promove uma pessoa a ADM.','/addadm '], ['/admn','Retira o ADM de uma pessoa.','/admn '],
  ['/addpessoa','Adiciona pelo número com DDI.','/addpessoa 5511999999999'],
  ['/criar','Cria um comando personalizado.','/criar /nome 5 2 mensagem'],
  ['/apagar','Apaga um comando personalizado.','/apagar /nome'], ['/parar','Para um envio em andamento.','/parar'],
  ['/filtro','Liga ou desliga o filtro.','/filtro on'], ['/farmaraura','Envia 67 cinco vezes.','/farmaraura'],
  ['/figurinhas','Repete uma figurinha respondida.','/figurinhas 5 2'], ['/fig','Converte uma foto respondida em figurinha.','/fig'],
  ['/figsom','Cria vídeo redondo a partir de vídeo/áudio respondido.','/figsom'],
  ['/rep','Repete um texto.','/rep oi 5'], ['/calc','Liga/desliga a calculadora.','/calc'],
  ['/play','Busca uma música.','/play nome da música'], ['/ia','Faz uma pergunta à IA.','/ia sua pergunta'],
  ['/ajuda','Explica os comandos no WhatsApp.','/ajuda']
].map(([name, description, example]) => ({ name, description, example }))

async function enviarTextoPainel(id, type, text) {
  if (!sockPainel?.user) throw new Error('WhatsApp ainda não está conectado. Confira se o bot está conectado no Termux.')
  let destino = id
  if (type === 'contact') {
    if (!id.endsWith('@s.whatsapp.net') && !id.endsWith('@lid')) throw new Error('Identificador de contato inválido.')
    const numero = id.endsWith('@s.whatsapp.net') ? id.split('@')[0].split(':')[0].replace(/\D/g, '') : ''
    // Para contatos PN, pede ao WhatsApp o JID atual. Para LID, tenta resolver
    // o telefone pela tabela local do Baileys e, se não houver, usa o próprio LID.
    if (numero && typeof sockPainel.onWhatsApp === 'function') {
      try {
        const encontrados = await sockPainel.onWhatsApp(numero)
        const encontrado = Array.isArray(encontrados) ? encontrados.find(x => x?.exists && x?.jid) : null
        if (encontrado?.jid) destino = encontrado.jid
      } catch (e) { console.warn('Não foi possível resolver JID do contato; tentando o JID salvo:', e.message) }
    } else if (id.endsWith('@lid')) {
      try {
        const pn = await sockPainel.signalRepository?.lidMapping?.getPNForLID?.(id)
        if (pn) destino = pn
      } catch (e) { console.warn('Não foi possível converter LID para telefone; tentando o LID:', e.message) }
    }
  } else if (type === 'group') {
    const grupos = await sockPainel.groupFetchAllParticipating()
    if (!grupos[id]) throw new Error('O bot não participa desse grupo. Atualize a lista de conversas.')
  }
  try { return await sockPainel.sendMessage(destino, { text }) }
  catch (e) {
    console.error(`Falha ao enviar mensagem (${type}, ${destino}):`, e)
    throw new Error(`O WhatsApp recusou o envio: ${e.message || 'erro desconhecido'}. Confira a conexão e tente atualizar a lista de conversas.`)
  }
}

const servidorPainel = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    return res.end(paginaPainel)
  }
  try {
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const body = await lerCorpo(req)
      if (typeof body.password !== 'string' || body.password !== PAINEL_SENHA) {
        return enviarJson(res, 401, { error: 'Senha incorreta.' })
      }
      const token = crypto.randomBytes(32).toString('hex')
      sessoesWeb.set(token, Date.now())
      return enviarJson(res, 200, { ok: true }, {
        'set-cookie': `alana_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`
      })
    }
    if (!sessaoValida(req)) return enviarJson(res, 401, { error: 'Faça login novamente.' })
    if (req.method === 'GET' && url.pathname === '/api/data') {
      recarregarContatosDisco()
      let groups = [], contactsList = []
      if (sockPainel?.user) {
        try {
          const gs = await sockPainel.groupFetchAllParticipating()
          groups = await Promise.all(Object.entries(gs).map(async ([id, g]) => {
            let nome = g.subject || ''
            // Alguns grupos chegam com subject vazio ou igual ao ID; tenta obter
            // os metadados atualizados antes de exibir o identificador técnico.
            if (!nome || nome === id || (/^\d{10,}@g\.us$/.test(nome))) {
              try { const meta = await sockPainel.groupMetadata(id); nome = meta?.subject || '' } catch {}
            }
            return { id, name: nome && nome !== id ? nome : 'Grupo sem nome disponível', type: 'group' }
          }))
        } catch (e) { console.warn('Falha ao sincronizar grupos no painel:', e.message) }
        const mapaContatos = new Map()
        for (const [jidOriginal, nomeOriginal] of Object.entries(contatos)) {
          const id = normalizarJidContato(jidOriginal)
          if (!id || (!id.endsWith('@s.whatsapp.net') && !id.endsWith('@lid'))) continue
          const nome = String(nomeOriginal || '').trim()
          if (!mapaContatos.has(id) || (!mapaContatos.get(id).name && nome)) mapaContatos.set(id, { id, name: nome, type: 'contact' })
        }
        for (const [jidOriginal, mensagens] of Object.entries(historicoPrivados)) {
          const id = normalizarJidContato(jidOriginal)
          if (!id || (!id.endsWith('@s.whatsapp.net') && !id.endsWith('@lid'))) continue
          const ultimoNome = mensagens?.at(-1)?.name || ''
          const atual = mapaContatos.get(id) || { id, name: '', type: 'contact' }
          if (!atual.name && ultimoNome) atual.name = ultimoNome
          mapaContatos.set(id, atual)
        }
        contactsList = [...mapaContatos.values()].map(c => ({ ...c, name: c.name || 'Contato sem nome salvo' })).sort((a,b) => a.name.localeCompare(b.name, 'pt-BR'))
      }
      const myNumber = sockPainel?.user?.id ? sockPainel.user.id.split(':')[0].split('@')[0] : '';
      return enviarJson(res, 200, { myNumber, words: [...extras].sort(), banned: [...usuariosBanidos].sort(), commands: comandosAjuda, groups, contacts: contactsList, stats: resumoStatsComandos() })
    }
    if (req.method === 'GET' && url.pathname === '/api/group/messages') {
      const id = url.searchParams.get('id') || ''
      if (!id.endsWith('@g.us')) return enviarJson(res, 400, {error:'Grupo inválido.'})
      const limite = Date.now() - JANELA_HISTORICO
      const messages = (historicoGrupos[id] || []).filter(m=>m.timestamp>=limite)
      return enviarJson(res, 200, {messages})
    }
    if (req.method === 'GET' && url.pathname === '/api/chat/messages') {
      const id = url.searchParams.get('id') || ''
      if (!id.endsWith('@s.whatsapp.net') && !id.endsWith('@lid')) return enviarJson(res, 400, {error:'Contato inválido.'})
      const limite = Date.now() - JANELA_HISTORICO
      const messages = (historicoPrivados[id] || []).filter(m => m.timestamp >= limite)
      return enviarJson(res, 200, {messages})
    }
    if (req.method === 'POST') {
      const body = await lerCorpo(req)
      if (url.pathname === '/api/contact/add') {
        const nome = String(body.name || '').trim().slice(0, 80)
        const numero = normalizarNumero(body.number)
        if (!nome) return enviarJson(res, 400, { error: 'Digite o nome do contato.' })
        if (numero.length < 10 || numero.length > 15) return enviarJson(res, 400, { error: 'Número inválido. Inclua DDI e DDD, por exemplo +55 11 99999-9999.' })
        if (!sockPainel?.user) return enviarJson(res, 503, { error: 'WhatsApp ainda não está conectado.' })
        let encontrados = []
        try { encontrados = typeof sockPainel.onWhatsApp === 'function' ? await sockPainel.onWhatsApp(numero) : [] }
        catch (e) { return enviarJson(res, 502, { error: 'Não consegui verificar esse número no WhatsApp: ' + (e.message || 'erro desconhecido') }) }
        const confirmado = Array.isArray(encontrados) ? encontrados.find(x => x?.exists && x?.jid) : null
        if (!confirmado) return enviarJson(res, 404, { error: 'O WhatsApp não confirmou esse número. Confira DDI, DDD e dígitos; nenhum contato foi adicionado.' })
        const jid = normalizarJidContato(confirmado.jid) || confirmado.jid
        contatos[jid] = nome
        // Se o Baileys disponibilizar o LID associado, guarda o mesmo nome nos dois IDs.
        const lid = confirmado.lid || confirmado.lidJid
        if (lid) contatos[normalizarJidContato(lid) || lid] = nome
        salvarContatos()
        return enviarJson(res, 200, { ok: true, id: jid, name: nome, displayNumber: '+' + numero, verified: true })
      }
      if (url.pathname === '/api/group/send') {
        const id = String(body.id || ''), text = String(body.text || '').trim()
        if (!id.endsWith('@g.us') || !text || text.length > 4000) return enviarJson(res, 400, {error:'Grupo ou mensagem inválidos.'})
        if (!sockPainel?.user) return enviarJson(res, 503, {error:'WhatsApp ainda não está conectado.'})
        const grupos = await sockPainel.groupFetchAllParticipating()
        if (!grupos[id]) return enviarJson(res, 403, {error:'O bot não participa desse grupo.'})
        const sent = await enviarTextoPainel(id, 'group', text)
        registrarMensagemGrupo({key:{remoteJid:id, id:sent?.key?.id, fromMe:true}, message:{conversation:text}, messageTimestamp:Math.floor(Date.now()/1000), pushName:'Alana'})
        return enviarJson(res, 200, {ok:true})
      }
      if (url.pathname === '/api/chat/send') {
        const id = String(body.id || ''), type = String(body.type || ''), text = String(body.text || '').trim()
        const valido = type === 'group' ? id.endsWith('@g.us') : type === 'contact' && (id.endsWith('@s.whatsapp.net') || id.endsWith('@lid'))
        if (!valido || !text || text.length > 4000) return enviarJson(res, 400, {error:'Conversa ou mensagem inválida.'})
        if (!sockPainel?.user) return enviarJson(res, 503, {error:'WhatsApp ainda não está conectado.'})
        const sent = await enviarTextoPainel(id, type, text)
        if (type === 'contact') {
          const arr = historicoPrivados[id] ||= []
          arr.push({ id: sent?.key?.id || `${Date.now()}`, timestamp: Date.now(), name: 'Você', text, fromMe: true })
          salvarHistoricoPrivados()
        } else {
          registrarMensagemGrupo({ key: { remoteJid: id, id: sent?.key?.id, fromMe: true }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now()/1000), pushName: 'Você' })
        }
        return enviarJson(res, 200, {ok:true})
      }
      if (url.pathname === '/api/chat/remove') {
        const id = String(body.id || ''), type = String(body.type || '')
        if (!sockPainel?.user) return enviarJson(res, 503, {error:'WhatsApp ainda não está conectado.'})
        if (type === 'group' && id.endsWith('@g.us')) {
          const grupos = await sockPainel.groupFetchAllParticipating()
          if (!grupos[id]) return enviarJson(res, 404, {error:'O bot não participa desse grupo.'})
          await sockPainel.groupLeave(id)
          delete historicoGrupos[id]
          salvarHistorico()
          return enviarJson(res, 200, {ok:true})
        }
        if (type === 'contact' && (id.endsWith('@s.whatsapp.net') || id.endsWith('@lid'))) {
          delete contatos[id]
          salvarContatos()
          return enviarJson(res, 200, {ok:true, localOnly:true})
        }
        return enviarJson(res, 400, {error:'Contato ou grupo inválido.'})
      }
      if (url.pathname === '/api/word/add' || url.pathname === '/api/word/remove') {
        const word = limpar(String(body.word || '').trim())
        if (!/^[a-z0-9]{2,30}$/.test(word)) return enviarJson(res, 400, { error: 'Digite uma única palavra (2 a 30 letras/números).' })
        if (url.pathname.endsWith('/add')) extras.add(word)
        else extras.delete(word)
        fs.writeFileSync(ARQ_PALAVRAS, JSON.stringify([...extras], null, 2))
        return enviarJson(res, 200, { ok: true })
      }
      if (url.pathname === '/api/user/ban' || url.pathname === '/api/user/unban') {
        const jid = jidDoNumero(body.number)
        if (!jid) return enviarJson(res, 400, { error: 'Número inválido. Use DDI + DDD + número.' })
        const numero = jid.split('@')[0]
        if (url.pathname.endsWith('/ban')) usuariosBanidos.add(numero)
        else usuariosBanidos.delete(numero)
        salvarBanidosBot()
        return enviarJson(res, 200, { ok: true })
      }
    }
    return enviarJson(res, 404, { error: 'Não encontrado.' })
  } catch (e) {
    console.error('Erro no painel web:', e)
    return enviarJson(res, 400, { error: e.message || 'Erro na requisição.' })
  }
})
servidorPainel.listen(PAINEL_PORTA, '127.0.0.1', () => {
  console.log(`🔐 Painel web privado: http://127.0.0.1:${PAINEL_PORTA}`)
  console.log('   Acesso local neste aparelho; defina PANEL_PASSWORD no ambiente para trocar a senha.')
})


iniciar().catch(console.error)
