ALANA V23 - CONEXAO POR CODIGO + CACHE DO /play

Instalação no Termux:
1. Faça backup da pasta atual do bot.
2. Extraia este ZIP na pasta do projeto, substituindo os arquivos incluídos.
3. NÃO apague a pasta sessao nem os arquivos JSON de dados já existentes.
4. Na pasta do projeto, execute npm install (se necessário) e depois npm start.
5. Abra no navegador do próprio celular: http://127.0.0.1:3000
6. Use a senha que você configurou para o painel. Se nunca alterou, a padrão é alvarengsx777.

Novidades da V18:
- Inclui na lista local os quatro contatos informados pelo dono: pai Wiliam, amor, agatha e livia.
- Adiciona formulário no painel para cadastrar nome e número com DDI.
- O botão “Verificar e adicionar contato” consulta o WhatsApp usando onWhatsApp antes de salvar.
- Se o WhatsApp não confirmar que o número existe, o painel informa o erro e não cadastra o contato.
- Após confirmação, o painel mostra o nome digitado e o número verificado para o usuário conferir se escolheu a pessoa certa.
- Mantém as funções anteriores de grupos, envio e estatísticas.

Importante:
- A verificação confirma que o número está registrado no WhatsApp; ela não consegue provar que o nome digitado corresponde à identidade real da pessoa. Confira o número exibido antes de enviar mensagens.
- Preserve sessao e seus arquivos JSON locais. A atualização não deve apagar seu histórico, estatísticas ou autenticação.
- O ZIP contém package.json, index.js e este README; não contém sua sessão nem seus dados locais.


Novidades da V22:
- A conexão agora é feita por código de pareamento (sem QR code).
- Se não houver sessão pareada, o bot pede o número com DDI+DDD (ou use NUMERO=5511999999999 npm start).
- O código aparece no terminal. No celular: WhatsApp > Aparelhos conectados > Conectar aparelho > Conectar com número de telefone.
- Código fixo padrão: BBBBBBBB. Para mudar: CODIGO_PAREAMENTO=XXXXXXXX (8 letras/números). Para código aleatório (gerado pelo WhatsApp): CODIGO_PAREAMENTO= npm start (vazio).
- Rode npm install após substituir os arquivos (qrcode-terminal foi removido).


Novidades da V23:
- /play agora guarda as músicas em cache (pasta cache_musicas + cache_musicas.json).
- Se a música já foi pedida antes, é enviada na hora, sem buscar nem baixar de novo.
- Guarda até 300 músicas; as menos usadas são apagadas automaticamente (mude CACHE_MUSICA_MAX no index.js).
- Cantor/música proibidos continuam valendo, mesmo para músicas em cache.
- Preserve a pasta cache_musicas ao atualizar, se quiser manter as músicas já baixadas.
