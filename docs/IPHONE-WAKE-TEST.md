# Teste da palavra de ativação no iPhone (protótipo)

Roteiro para o dono testar o protótipo "Lotties Wake" no iPhone (iOS 27). Desenho e detalhes técnicos:
docs/design/51-wake-word.md, seção 15.

**O que é.** Uma versão de teste do Lotties com uma tela de diagnóstico a mais. Ela responde a três perguntas: o
reconhecedor Vosk ouve "lótis" (e "lotties" em inglês) e comandos curtos; ele continua ouvindo com a tela bloqueada; o
que acontece depois de uma ligação, da Siri, de um alarme ou de outro app de áudio.

**O que ela nunca faz.** Não registra nada (nenhuma mamadeira, fralda ou dado do bebê) e não envia nada ao servidor. O
que ela ouve depois da palavra aparece só na tela e some ao fechar a tela. No iPhone fica um registro de horários e
códigos (sem nada do que foi dito), que você pode apagar. O texto ouvido só entra no relatório do primeiro **teste
guiado** se você ligar a opção "Incluir no relatório o texto reconhecido". A exceção é o **teste guiado v2** (versão
63.4, abaixo): ele grava um áudio curto de cada tentativa e guarda o que entendeu, no iPhone, até você apagar.

**Versão 62.2 em diante.** A 62.1 tinha as palavras antigas do inglês ("lottie's", que não existe no modelo): pelo
código, em English ela devia parar em "Problema no modelo" com "Fora do modelo: lottie's" e não ouvir nada. A 62.2 tem
as palavras finais (lottie, lot ease, hey lottie, ask lottie) e o teste guiado com relatório.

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

## Teste guiado v2 (versão 63.4, comece por ele)

O celular fala cada frase, apita, ouve e segue sozinho: depois de começar, você não toca mais na tela. Uns 7 minutos.
Ele **grava um áudio curto de cada tentativa** (só a sua voz, depois do bipe) e **sempre guarda o que entendeu**, para
comparar o que você disse de verdade com o que ele entendeu. Tudo fica no iPhone, dentro do app, até você apagar.

**O celular nunca diz a palavra.** Quando ele disser "diga o nome do app e: fralda de xixi", você diz **"lótis, fralda
de xixi"** (em English ele diz "say the app's name and: wet diaper" e você diz "lotties, wet diaper"). Diga só as frases
do teste e nunca o nome de um bebê: o que for dito perto do celular pode ficar no áudio e no relatório.

1. Instale a versão **63.4** pelo TestFlight (ela substitui o Lotties, como antes). Abra o teste: toque e segure o ícone
   > "Teste da palavra de ativação".
2. Escolha **Português** no alto. Volume na metade, celular a meio metro, ambiente quieto.
3. Na seção **Teste guiado v2**, leia o aviso e toque em **Teste guiado v2 (Português)**. Na primeira vez, permita o
   microfone. Começar apaga o teste v2 anterior e os áudios dele.
4. **Bloco A (tela aberta, 9 frases).** Para cada frase o celular diz "Frase N. Depois do bipe, diga ..." e a tela
   mostra a frase exata. Depois do bipe, diga a frase. Em duas frases ele faz em seguida uma pergunta de teste
   ("Responda sim depois do bipe" ou "Responda não depois do bipe"): espere o bipe e responda **sim** ou **não**, como
   ele pediu. Se ele não ouvir a palavra, repete a frase uma vez ("Mais uma vez").
5. **Bloco B (tela bloqueada, 5 frases).** Quando ele disser "Bloqueie a tela agora. O teste continua em 2 minutos",
   bloqueie com o botão lateral e espere em silêncio. Depois de 2 minutos ele fala as frases com a tela bloqueada: faça
   igual ao bloco A, sem olhar a tela.
6. **Bloco C (4 frases que não devem ativar).** Quando ele disser "Pode desbloquear o celular e olhar a tela",
   desbloqueie e abra o teste. Diga cada frase depois do bipe. Em duas delas ("lotes de terreno" e "a flor de lótus") ele
   pede para ler a frase da tela, porque o celular não fala essas palavras.
7. No fim ele diz "Fim do teste" e para de ouvir; a tela **Revisão** abre sozinha (ou toque em **Revisar as
   tentativas**).
8. **Revisão.** Em cada tentativa toque em **Ouvir** e marque **Falei isso**, **Falei outra coisa** (e escreva o que
   falou, sem nomes) ou **Não falei**. Cada marca é salva na hora; dá para revisar depois, mesmo fechando o app.
9. **Relatório.** Toque em **Ver e compartilhar o relatório** > **Compartilhar**. Ele tem a tabela do teste v2 (o que
   foi pedido, o que você marcou, a palavra ouvida, o que o celular entendeu e as alternativas, a resposta do sim/não e
   por que foi aceita ou não, o nome do áudio) e diz se os áudios foram compartilhados. O relatório **não** tem áudio.
10. **Áudios.** Toque em **Compartilhar os áudios**: sai um `.zip` com um `.wav` por tentativa (o nome bate com a coluna
    "clip" do relatório). Mande junto com o relatório. Os áudios só saem do celular por esse botão.
11. **Apagar.** Depois de enviar, toque em **Apagar os áudios e o teste**. Também apaga tudo ao começar um novo teste
    v2 ou ao remover o app.

Uma ligação ou a Siri no meio: a tentativa daquele momento fica como interrompida e o teste continua sozinho quando a
escuta voltar. **Encerrar o teste guiado v2** (ou **Parar**, ou fechar a tela) termina o teste; o que já foi feito fica
salvo.

**Anote (papel ou mensagem):** se ouviu inteira, cortada ou não ouviu cada coisa que o celular falou (principalmente com
a tela bloqueada); se ouviu os bipes; se algo ativou sem você falar; barulhos por perto (TV, pessoas). Não precisa anotar
o que você disse: o áudio e a revisão mostram.

## Teste guiado (primeira versão)

O teste guiado mostra uma frase por vez e anota sozinho o que aconteceu. Faça uma vez em Português e uma vez em
English, com a tela aberta, em silêncio, a meio metro do celular.

1. Abra a tela de teste e escolha o idioma no alto.
2. Na seção **Teste guiado**, decida a opção **"Incluir no relatório o texto reconhecido"**:
   - **desligada** (padrão): o relatório tem só horários, códigos, a grafia que o reconhecedor usou e a confiança;
   - **ligada**: o relatório guarda também o que o reconhecedor ouviu depois da palavra, só durante as etapas do teste
     guiado. É isso que mais ajuda a melhorar os comandos. Atenção: qualquer pessoa falando perto do celular durante uma
     etapa pode ser transcrita. O texto fica só na memória do iPhone, não vai para o registro de eventos, não é enviado
     a lugar nenhum e some ao fechar a tela.
3. Toque em **Começar o teste guiado**. Se a escuta estava parada, ela começa sozinha (na primeira vez, permita o
   microfone).
4. Para cada frase: diga a frase mostrada, espere o bipe (ou uns 3 segundos se não apitar) e toque em **Próxima**.
   - **Repetir**: tenta a mesma frase de novo (as duas tentativas ficam no relatório).
   - **Pular**: passa para a próxima sem contar.
   - Em "Observação desta etapa" você pode escrever algo curto (por exemplo "falei baixo"). Não escreva nomes.
5. As frases vêm nesta ordem: a palavra sozinha (6 vezes), a palavra com um comando (fralda, mamadeira de 120 ml e de
   4 onças, dormiu, acordou, peito, duas perguntas), frases que **não** devem ativar ("lotes de terreno", "loteria",
   "olha o pote"...) e 1 minuto de silêncio ou TV ligada (passa sozinho; não diga a palavra). "A flor de lótus" pode
   ativar, porque "lótus" é uma das grafias da palavra: o teste mede quantas vezes.
6. Se o celular ativar numa frase que não devia, ou entre as frases, aparece em **Ativações falsas no teste guiado**,
   com a hora.
7. No fim aparece o resumo (quantas ativou, ativações falsas, puladas). Se quiser, escreva uma observação do teste todo.
8. Pare, troque o idioma e repita do passo 2. Os dois testes ficam no mesmo relatório até você fechar a tela.

### Comparar o fim do comando (Atual e Paciente)

Alguns comandos saíram cortados ("mamadeira de quatro" em vez de "mamadeira de quatro onças", "quanto leite" em vez de
"quanto leite hoje") ou vazios ("fralda de xixi" não deu nada). Este teste mostra por quê: o reconhecedor pode estar
fechando o comando numa pausa curta. Faça o teste guiado **duas vezes seguidas, em Português**, uma com o fim do
comando **Atual** e outra com **Paciente**, e mande **um** relatório com os dois.

1. Abra a tela de teste e escolha **Português** no alto.
2. Ligue **"Incluir no relatório o texto reconhecido"**. Sem ela o relatório mostra só números (quantos pedaços o
   reconhecedor fechou, quantas palavras desconhecidas e conhecidas, quando), sem o que foi ouvido.
3. Em **Fim do comando**, escolha **Atual**.
4. Toque em **Começar o teste guiado**. **Não** use "Começar a ouvir" para isso: a escuta sozinha não faz o teste
   guiado, e fora do teste guiado o fim do comando é sempre o Paciente (desde a versão da sonda do T10, abaixo).
5. Faça todas as frases como no roteiro acima. Depois de dizer um comando, espere aparecer na tela a linha "Depois da
   palavra: ..." antes de tocar em **Próxima** (enquanto o celular ouve o comando, ele não ouve a palavra da frase
   seguinte).
6. No fim (ou em **Encerrar o teste guiado**), o resumo aparece como "Português, atual: ...".
7. **Sem fechar a tela**, em **Fim do comando** escolha **Paciente** (só dá para trocar entre um teste e outro, nunca no
   meio) e toque de novo em **Começar o teste guiado**. Fale do mesmo jeito e na mesma distância. No Paciente o
   reconhecedor espera uma pausa mais longa antes de fechar o comando, então a linha "Depois da palavra" demora mais a
   aparecer (até uns 8 segundos): espere por ela.
8. No fim aparecem os dois resumos, "Português, atual" e "Português, paciente". Toque em **Ver e compartilhar o
   relatório** e confira que ele tem **dois** "guided test pt-BR", um com "command endpoint mode current" e outro com
   "command endpoint mode patient". Compartilhe esse relatório.
9. Se a escuta parar no meio (ligação, por exemplo), toque em **Continuar**: o teste segue no mesmo modo. Fechar a tela
   apaga os dois testes: só feche depois de compartilhar.

Para cada comando o relatório mostra, logo abaixo da etapa, uma linha "stage 2 detail" (o modo, quanto áudio foi
repassado de antes da palavra, onde a palavra terminou e quanto áudio o reconhecedor da palavra tinha recebido) e cada
pedaço que o reconhecedor fechou: em que momento (ms desde o início do comando), se veio do áudio repassado ou do vivo,
por que fechou (pausa ou tempo máximo) e quantas palavras desconhecidas (`[unk]`) e conhecidas tinha, inclusive os
pedaços vazios. Com o texto ligado ele mostra também o texto de cada pedaço com os `[unk]`, o tempo e a confiança de
cada palavra e o texto conforme ele mudava enquanto você falava. Desligar a opção apaga tudo isso dos testes já feitos.

### Enviar o relatório

1. Toque em **Ver e compartilhar o relatório**. Aparece o relatório inteiro na tela: leia antes de enviar
   (principalmente se o texto reconhecido estiver ligado).
2. Toque em **Compartilhar** (no alto) e escolha onde mandar (WhatsApp, e-mail, Arquivos...). O arquivo
   `lotties-wake-report-....txt` é criado só para isso e apagado quando a janela de compartilhar fecha.
3. Ou toque em **Copiar relatório** e cole numa mensagem.
4. Mande para o desenvolvedor. **Não feche a tela de teste antes de enviar**: fechar apaga o teste guiado.

O relatório tem: o resumo por idioma (acertos, erros, ativações falsas), cada etapa (frase, se ativou, grafia,
confiança, tempo desde o início da etapa, o que aconteceu depois da palavra, tela bloqueada ou não), as ativações
falsas, o estado e os códigos de erro (inclusive palavras que faltam no modelo), a versão (modelo, commit, versão do
app), o modelo do iPhone e a versão do iOS (sem o nome do aparelho), o registro de eventos e, no fim, os mesmos dados em
JSON. Nunca tem áudio, conta, nome ou dado do bebê.

## Sonda do T10: falar e perguntar com o celular bloqueado

Antes de construir o T10 (anotar com o celular bloqueado), precisamos saber se o iPhone consegue **falar uma pergunta e
ouvir o "sim"** com a tela bloqueada. Sem isso, com a confirmação ligada (o padrão), nada seria anotado com o celular
bloqueado. Desenho: docs/design/51-wake-word.md, seção 17.4 ("P0") e a lista de verificação no aparelho, itens 1 a 6.

**O que a sonda faz.** Com **"Depois de cada ativação, falar e perguntar"** ligado, depois de cada comando ("lótis,
fralda de xixi") o celular diz uma frase fixa de teste ("Este é um teste de voz do aplicativo. Diga sim para responder a
este teste.") e escuta 4 segundos por "sim" ou "não". Ela **não registra nada** (nenhuma fralda, nenhum dado do bebê). O
registro de eventos guarda só códigos e horários: se a frase foi tocada até o fim, se ouviu sim, não ou nada, a confiança
e quanto tempo levou. Nunca o que foi dito. Enquanto o celular fala, ele não ouve a palavra (para não ouvir a própria
voz). Fora do teste guiado o comando agora termina no modo Paciente.

**Importante.** O celular saber que "tocou a frase até o fim" não prova que alguém ouviu. Em cada teste, **anote você
mesmo** se ouviu a frase inteira, só um pedaço ou nada, e de onde o som saiu (alto-falante do celular ou AirPods).

### Preparar

1. Abra a tela de teste (toque e segure o ícone > "Teste da palavra de ativação") e escolha **Português**.
2. Toque em **Apagar o registro de eventos**, para o relatório ter só esta sonda.
3. Ligue **"Depois de cada ativação, falar e perguntar"**. Deixe **"Falar com speak() em vez de write (controle)"**
   desligado (é o modo que o T10 usaria). As chaves só mudam com a escuta parada.
4. Deixe "Bipe ao ouvir a palavra" ligado e o volume do celular na metade.
5. Toque em **Começar a ouvir**. Faça um teste com a tela aberta: diga "lótis, fralda de xixi", espere a frase de teste e
   diga "sim". Em **Eventos** devem aparecer `probe_speech` (com `write full played`) e `probe_confirm` (começando por
   `yes`).

O que os códigos querem dizer: `probe_speech` começa com o modo (`write` ou `speak`), o resultado (`full` = tocou até o
fim, `cut` = cortou no meio, `failed` = não tocou, `no_voice` = sem voz do idioma) e o motivo; depois os tempos em ms,
`locked 1` se a tela estava bloqueada e `out` (para onde o som foi: `Speaker` é o alto-falante). `probe_confirm` começa
com a resposta (`yes`, `no` ou `none` = nada claro).

### Item 1: a frase com a tela bloqueada (5 minutos e depois 1 hora)

1. Com a escuta ligada, bloqueie o celular (botão lateral) e espere **5 minutos**.
2. Diga "lótis, fralda de xixi" e espere. Anote: ouviu a frase de teste **inteira**, cortada ou nada? Responda "sim".
3. Repita 3 vezes, com uns 20 segundos entre uma e outra.
4. Deixe bloqueado por **1 hora** e repita os passos 2 e 3.
5. **Com música:** abra um app de música (ou ruído branco), toque algo, volte, comece a ouvir, bloqueie e repita o passo
   2 duas vezes. Anote se a música continuou e se a frase foi ouvida por cima dela.
6. **Com AirPods:** conecte os AirPods, comece a ouvir, bloqueie e repita o passo 2 duas vezes. Anote **de onde** saiu a
   frase (AirPods ou alto-falante do celular).
7. **Controle:** pare a escuta, ligue "Falar com speak() em vez de write (controle)", comece a ouvir de novo e repita os
   passos 1 a 3 (5 minutos bloqueado). Anote do mesmo jeito. Depois desligue o controle.

### Item 2: a resposta logo depois da frase (bloqueado)

Com a escuta ligada (controle desligado) e o celular bloqueado, faça cada linha 2 vezes, com o celular no alto-falante e
depois com os AirPods:

1. Comando, frase, e você diz **"sim"** logo depois que a frase termina.
2. Comando, frase, e você diz **"não"**.
3. Comando, frase, e você fica em **silêncio**.
4. Comando, frase, com a **TV ligada** perto e você em silêncio.

Anote para cada um o que você fez. No relatório, o `probe_confirm` deve dizer `yes`, `no`, `none` e `none`. Se aparecer
`yes` ou `no` quando você ficou em silêncio, o celular pode ter ouvido a própria voz: anote isso com destaque.

### Item 3: interrupções com o celular bloqueado

Com a escuta ligada e o celular bloqueado, faça cada uma **duas vezes**: uma enquanto ele só está ouvindo e outra
**durante a frase de teste** (diga o comando e provoque a interrupção logo que a frase começar):

1. Uma ligação recusada.
2. Uma ligação atendida (fale 1 minuto e desligue).
3. A Siri (pergunte as horas).
4. Um alarme ou timer do app Relógio (deixe tocar e pare).
5. Um app de áudio que não mistura (por exemplo um vídeo ou podcast tocando em outro app).

Depois de cada uma, **sem desbloquear**, diga "lótis, fralda de xixi": a frase de teste veio? Anote se a escuta voltou
sozinha. Se não voltou, desbloqueie, abra o Lotties e anote se voltou ao abrir. Em Eventos aparecem
`interruption_began`, `interruption_ended`, `resume ok` ou `resume no`, e um `probe_speech` com
`cancelled_interrupted` se a interrupção cortou a frase.

### Item 4: as vozes do celular

Nada a fazer: ao tocar em **Começar a ouvir** com a sonda ligada, o registro ganha dois `probe_voices` (Português e
English) com quantas vozes o celular tem de cada qualidade (`default`, `enhanced`, `premium`) e qual a sonda usa. Não
baixe vozes novas antes deste teste. Se quiser, anote também o que aparece em Ajustes > Acessibilidade > Conteúdo
Falado > Vozes > Português (Brasil) e Inglês.

### Item 5: o JavaScriptCore depois de 1 hora bloqueado

Nada a fazer além de deixar a escuta ligada e o celular bloqueado por pelo menos 1 hora (pode ser junto com o item 1 ou
o 6). A cada 5 minutos o registro ganha um `probe_js` (`ok` e o tempo em ms). No relatório, a linha `probe js` diz
quantos deram certo e o mais lento.

### Item 6: bateria por hora com a frase depois de cada ativação

1. Carregue o celular, desligue o carregador e anote a bateria.
2. Comece a ouvir com a sonda ligada e bloqueie o celular.
3. Durante **2 horas**, diga "lótis, fralda de xixi" a cada 10 minutos (12 vezes) e responda "sim".
4. No fim, anote a bateria e o tempo ouvindo. O relatório mostra a bateria no início e agora, e cada `alive` (a cada 5
   minutos) traz a bateria.

### Exportar o relatório da sonda

1. Desbloqueie, abra a tela de teste e toque em **Parar**.
2. Toque em **Ver e compartilhar o relatório**. Confira no topo a linha `speak and ask after each wake on` e, mais abaixo,
   as linhas `probe speech`, `probe answers`, `probe js` e `probe voices`.
3. Toque em **Compartilhar** e mande para o desenvolvedor junto com as suas anotações (a tabela abaixo).

### Tabela da sonda

| Item | Hora | Bloqueado há quanto tempo | Modo (write ou speak) | Som saiu de (celular ou AirPods) | Ouvi a frase (inteira, cortada, nada) | O que eu respondi | Observação |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 (5 min) | | | | | | | |
| 1 (1 h) | | | | | | | |
| 1 música | | | | | | | |
| 1 AirPods | | | | | | | |
| 1 controle | | | | | | | |
| 2 sim | | | | | | | |
| 2 não | | | | | | | |
| 2 silêncio | | | | | | | |
| 2 TV | | | | | | | |
| 3 ligação recusada | | | | | | | |
| 3 ligação atendida | | | | | | | |
| 3 Siri | | | | | | | |
| 3 alarme | | | | | | | |
| 3 outro app de áudio | | | | | | | |
| 6 bateria | | | | | | | |

## Os testes

Para cada teste, anote na tabela do fim: a hora, o que você fez e o que a tela mostrou depois. Diga sempre **"lótis"**
(a tela mostra a grafia que o reconhecedor usa: "lotes", "lótus", "peça ao lotes"; isso é esperado).

1. **Tela aberta, silêncio, a meio metro.** Diga "lótis" 10 vezes (espere o bipe). Depois: "lótis, fralda de xixi",
   "lótis, marque uma mamadeira de 120", "peça ao lótis uma mamadeira de 90", "lótis, ela dormiu". Anote quantas vezes
   apareceu em "Palavra ouvida" e o que apareceu em "Ouvido depois da palavra".
2. **Coisas que não devem ativar.** Diga "lotes de terreno", "lótus", "loteria", "olha o pote"; deixe uma conversa normal
   por 5 minutos e a TV ligada por 10 minutos. Anote cada ativação falsa (a hora aparece na lista).
3. **Inglês.** Pare, troque para English e repita 1 e 2 com "lotties", "hey lotties, log a wet diaper",
   "ask lotties to log a bottle of 4 ounces" (a tela mostra a grafia do reconhecedor: "lottie", "lot ease",
   "hey lottie", "ask lottie"; isso é esperado).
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

- Toque em **Ver e compartilhar o relatório** (ou **Copiar relatório**) e mande para o desenvolvedor. Fora do teste
  guiado, o relatório tem só horários, códigos, as grafias configuradas que dispararam, confianças e contagens; nunca o
  que foi dito.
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

O som é analisado dentro do app, no iPhone, e nunca é enviado. Só o teste guiado v2 grava áudio: um áudio curto de
cada tentativa, que fica no iPhone (dentro do app, fora do backup) até você tocar em **Apagar os áudios e o teste**,
começar outro teste v2 ou remover o app, e só sai do celular se você tocar em **Compartilhar os áudios**. Qualquer pessoa
perto do celular é ouvida enquanto o teste está ligado: avise quem estiver em casa. O indicador laranja do microfone fica aceso enquanto ele
ouve. Com "Incluir no relatório o texto reconhecido" ligado, o que alguém disser perto do celular durante uma etapa do
teste guiado pode aparecer no relatório: leia o relatório antes de compartilhar. O app não envia o relatório: ele só sai
do celular quando você compartilha ou copia.
