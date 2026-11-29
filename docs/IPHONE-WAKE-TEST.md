# Teste da palavra de ativação no iPhone (protótipo)

Roteiro para o dono testar o protótipo "Lotties Wake" no iPhone (iOS 27). Desenho e detalhes técnicos:
docs/design/51-wake-word.md, seção 15.

**O que é.** Uma versão de teste do Lotties com uma tela de diagnóstico a mais. Ela responde a três perguntas: o
reconhecedor Vosk ouve "lótis" (e "lotties" em inglês) e comandos curtos; ele continua ouvindo com a tela bloqueada; o
que acontece depois de uma ligação, da Siri, de um alarme ou de outro app de áudio.

**O que ela nunca faz.** Não registra nada (nenhuma mamadeira, fralda ou dado do bebê), não envia nada ao servidor, não
grava áudio. O que ela ouve depois da palavra aparece só na tela e some ao fechar a tela. No iPhone fica só um registro
de horários e códigos (sem nada do que foi dito), que você pode apagar.

## Antes de começar

1. A versão só chega pelo TestFlight depois que você aprovar o envio. Ela tem o nome "Lotties Wake" e um número de
   versão com ponto (por exemplo 41.1). Ela **substitui** o Lotties instalado (é o mesmo app); o resto do app funciona
   como sempre.
2. No TestFlight, desligue as "Atualizações automáticas" do Lotties durante o teste, para ele não trocar de versão
   sozinho.
3. Para abrir o teste: **toque e segure o ícone "Lotties Wake" > "Teste da palavra de ativação"**. Na primeira vez,
   permita o microfone.
4. Escolha o idioma (Português: lótis / English: lotties) e toque em **Começar a ouvir**. Com "Bipe ao ouvir a palavra"
   ligado, o celular apita baixinho cada vez que ouve a palavra.
5. Fechar a tela de teste para a escuta. Para usar o resto do app, pare o teste antes.

## Os testes

Para cada teste, anote na tabela do fim: a hora, o que você fez e o que a tela mostrou depois. Diga sempre **"lótis"**
(a tela mostra a grafia que o reconhecedor usa: "lotes", "lótus", "peça ao lotes"; isso é esperado).

1. **Tela aberta, silêncio, a meio metro.** Diga "lótis" 10 vezes (espere o bipe). Depois: "lótis, fralda de xixi",
   "lótis, marque uma mamadeira de 120", "peça ao lótis uma mamadeira de 90", "lótis, ela dormiu". Anote quantas vezes
   apareceu em "Palavra ouvida" e o que apareceu em "Ouvido depois da palavra".
2. **Coisas que não devem ativar.** Diga "lotes de terreno", "lótus", "loteria", "olha o pote"; deixe uma conversa normal
   por 5 minutos e a TV ligada por 10 minutos. Anote cada ativação falsa (a hora aparece na lista).
3. **Inglês.** Pare, troque para English e repita 1 e 2 com "lotties", "hey lotties, log a wet diaper",
   "ask lotties to log a bottle of 4 ounces".
4. **Tela bloqueada.** Comece a ouvir e bloqueie o celular (botão lateral). Espere 2 minutos e diga "lótis" 5 vezes:
   ouviu o bipe com a tela bloqueada? Desbloqueie e confira se as ativações apareceram e se o estado continua "Ouvindo".
5. **Ligação.** Com a escuta ligada e a tela bloqueada, peça para alguém ligar: (a) recuse a ligação; (b) em outra
   ligação, atenda, fale 1 minuto e desligue. Sem desbloquear, diga "lótis" 3 vezes. Depois desbloqueie e veja em
   "Eventos": `interruption_began`, `interruption_ended`, `resume ok` ou `resume no`, e se a palavra foi ouvida depois da
   ligação. Repita com "Pedir ao iOS para não interromper em alertas de chamada" ligado.
6. **Siri.** Com a escuta ligada e a tela bloqueada, chame a Siri e pergunte as horas. Depois diga "lótis" 3 vezes e
   confira como no teste 5.
7. **Alarme.** Crie um timer de 1 minuto no app Relógio, bloqueie o celular, deixe tocar e pare o alarme. Diga "lótis"
   3 vezes e confira.
8. **App de ruído branco (ou música).** (a) Ligue o ruído branco e depois comece a ouvir; (b) na ordem contrária. Anote
   se o ruído continua tocando, se a escuta continua e se a palavra é ouvida com o ruído ao fundo.
9. **Noite no carregador.** Comece a ouvir à noite, bloqueie e deixe carregando. De manhã anote: tempo ouvindo,
   bateria, ativações falsas da noite. Em "Eventos" aparece um `alive` a cada 5 minutos: um buraco entre eles mostra
   quando o iOS parou o app.
10. **Noite na bateria.** O mesmo sem carregador: anote a bateria no início e no fim e o tempo ouvindo.
11. **App fechado à força.** Com a escuta ligada, feche o app deslizando para cima. Abra de novo o teste: deve aparecer
    `previous_session_unexpected_end` em "Eventos".

## Depois de cada teste

- Toque em **Copiar relatório** e cole numa nota ou mensagem para o desenvolvedor. O relatório tem só horários, códigos,
  as grafias configuradas que dispararam, confianças e contagens; nunca o que foi dito.
- Se quiser separar os testes, toque em **Apagar o registro de eventos** antes do próximo.

## Tabela para anotar

| Teste | Hora | Tela bloqueada? | Carregando? | Ativações certas / tentativas | Ativações falsas | Continuou ouvindo depois? | Observação |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | | |
| 2 | | | | | | | |
| 3 | | | | | | | |
| 4 | | | | | | | |
| 5a | | | | | | | |
| 5b | | | | | | | |
| 6 | | | | | | | |
| 7 | | | | | | | |
| 8a | | | | | | | |
| 8b | | | | | | | |
| 9 | | | | | | | |
| 10 | | | | | | | |
| 11 | | | | | | | |

## Voltar para a versão normal

- No TestFlight: Lotties > **Versões anteriores** (Previous Builds) > instale a última versão normal (o número sem
  ponto, por exemplo 41). Ela substitui o protótipo. Ou espere a próxima versão normal (número maior) e instale.
- Os dados do app ficam no aparelho, porque é o mesmo app (o TestFlight não garante isso por escrito: veja a seção
  15.6 do desenho). Antes de trocar, deixe o app sincronizar (sem nada pendente).
- Depois do teste, o protótipo pode ser expirado no App Store Connect (TestFlight > a versão > Expire Build), para
  ninguém mais instalar.

## Privacidade

O som é analisado dentro do app, no iPhone, e nunca é gravado nem enviado. Qualquer pessoa perto do celular é ouvida
enquanto o teste está ligado: avise quem estiver em casa. O indicador laranja do microfone fica aceso enquanto ele
ouve.
