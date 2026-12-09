# Anotar falando com o iPhone bloqueado (T10): roteiro de teste

Roteiro para o dono testar no iPhone a versão "Lotties Wake" do T10: com o celular bloqueado, "lótis, acaba de dormir"
anota o começo do sono. Desenho e detalhes técnicos: docs/design/51-wake-word.md, seção 17 (lista do aparelho em 17.4,
itens 7 a 18; o widget "Comandos" da tela bloqueada está na seção 18.11 e nos itens 18 a 25 deste roteiro). Guia de
comandos: docs/VOICE-COMMANDS.md, seção 5b.

**Atenção: nada disto rodou ainda.** O código Swift do T10 ainda não foi compilado nem rodou num aparelho. A primeira
versão pode nem abrir a escuta; se der "Problema" logo ao começar, anote a mensagem e pare.

**O que ela faz.** Depois de "lótis" e um comando, o próprio iPhone entende, pergunta e responde, mesmo bloqueado. O
comando fica guardado no iPhone (o tipo e os valores, nunca as palavras) e só entra no registro do bebê quando o Lotties
está aberto na tela; aí ele é conferido com o registro e sincronizado como qualquer anotação. O som nunca é gravado nem
enviado. O que não puder ser anotado como o celular disse aparece em **"Comandos de voz não anotados"**.

## Como conseguir a versão

1. A versão só chega pelo TestFlight depois que você aprovar o envio (o envio é feito à mão no workflow "iOS wake word (T10)",
   com um número de versão com ponto, por exemplo 41.2). Ela tem o nome "Lotties Wake" e **substitui** o Lotties
   instalado (é o mesmo app).
2. Antes de trocar, abra o Lotties normal e deixe sincronizar.
3. No TestFlight, desligue as "Atualizações automáticas" do Lotties durante o teste.
4. No app: **Ajustes > Experimental > Mãos livres > Ouvir “lótis” (experimental)**. Leia a explicação, marque as duas
   caixas, permita o microfone e toque em **Começar a ouvir**. Não há modelo para baixar: ele vem dentro do app.

## Antes dos testes

- **"Perguntar antes de anotar"** vem ligado: todo comando é repetido pelo celular e só é anotado depois do seu "sim".
- **Responda depois do bipe.** Depois da pergunta o celular dá um bipe duplo; diga "sim" (ou "não") **depois** dele. Um
  "sim" dito em cima do bipe não vale.
- **Só o alto-falante do celular.** AirPods e outros fones Bluetooth não são suportados nesta versão: desconecte-os.
- **Só bipes (noite)** com "Perguntar antes de anotar" ligado **não anota nada** (a pergunta precisa ser falada). O
  mesmo vale se o iPhone não tiver voz offline do idioma.
- Não há teste guiado nem modo só ouvir no iPhone nesta versão.
- **Tela bloqueada (Atividade ao Vivo, a partir da versão com T11).** Enquanto ouve, a tela bloqueada mostra "Ouvindo";
  depois de "lótis" mostra "Pode falar" **no lugar do bipe** (o bipe só toca com **"Bipe ao ouvir"** ligado, ou se as
  Atividades ao Vivo do Lotties estiverem desligadas nos ajustes do iPhone). Depois de um comando: "Na fila" até o
  Lotties anotar, "Anotado" depois, ou "Não anotei" com o motivo. A linha "Voz:" nos ajustes diz a qualidade da voz; se
  for "básica", baixe uma voz Aprimorada ou Premium em Ajustes > Acessibilidade > Conteúdo Falado > Vozes e comece a
  ouvir de novo.

## Lista de verificação (nesta ordem)

Fale a meio metro do celular, em voz normal. "Bloqueado" = tela apagada, com a escuta já ligada antes.

7. Bloqueado: "lótis, acaba de dormir" > o celular pergunta > bipe > "sim" > ele diz que anotou. Desbloqueie e abra o
   Lotties: o começo do sono está no registro na hora em que você falou, com "Feito pelo Mãos livres", e sincroniza
   (confira em outro aparelho).
8. Desligue "Perguntar antes de anotar". Bloqueado: "lótis, mamadeira de 120" é anotada **sem** pergunta; "lótis,
   dormiu" **ainda pergunta**. Ligue de novo depois.
9. Bloqueado: "lótis, fralda de xixi", "sim"; depois "lótis, desfazer", "sim". Ao abrir o Lotties: nenhuma fralda nova.
10. Com um sono em andamento, pare o sono em **outro** celular. Depois, bloqueado: "lótis, acordou", "sim". Ao abrir o
    Lotties: nada é anotado e o comando aparece em "Comandos de voz não anotados".
11. "lótis", 2 segundos de silêncio, "lótis, fralda de xixi": uma fralda só, sem recusa.
12. Bloqueado, diga estas 10 frases (uma por vez, esperando a resposta; responda "não" às perguntas para não encher o
    registro, ou apague depois): "lótis, fralda de xixi", "lótis, fralda suja", "lótis, mamadeira de 120 ml", "lótis,
    mamadeira de 4 onças", "lótis, ela dormiu", "lótis, ela acordou", "lótis, começou no peito esquerdo", "lótis, parou
    de mamar", "lótis, quando foi a última mamada", "lótis, quanto leite hoje". Anote quantas o celular entendeu
    certo de primeira.
13. Com comandos esperando (fale alguns com o Lotties fora da tela), feche o Lotties à força (deslize para cima no
    seletor de apps) e abra de novo: os comandos são anotados; a linha de estado diz que a escuta parou.
14. Logo depois de um comando dito bloqueado, saia da conta: o comando é enviado ou contado no aviso de "não
    sincronizado"; depois de sair, a escuta está desligada.
15. Bloqueado: "lótis, pausa a escuta": o indicador de microfone (ponto laranja / ícone na Ilha Dinâmica) some. Abra o
    Lotties depois de 30 minutos: a escuta volta.
16. Escolha "Parar de ouvir depois de" 2 horas e bloqueie: a escuta para na hora certa (o indicador some).
17. Uma noite com a TV ligada perto e "Perguntar antes de anotar" ligado: de manhã, nada foi anotado sem alguém pedir.
18. Widget "Comandos" (versão 63.12 em diante): na tela bloqueada, toque e segure > Personalizar > tela bloqueada >
    toque na área dos widgets > Lotties > **Comandos** (o retangular; o redondo tem só Falar). Ele mostra Falar, Fralda e
    Dormiu (ou Acordou, se o bebê está dormindo). Nenhum nome de bebê, de pessoa ou de remédio aparece.
19. Bloqueado, toque em **Fralda**. Anote se o iPhone pediu Face ID ou o código antes. Abra o Lotties: há uma fralda de
    xixi na hora do toque, e ela sincroniza (confira em outro aparelho).
20. Toque em **Dormiu**: o botão vira Acordou (anote quanto tempo leva e se pediu Face ID). Depois toque em **Acordou**.
    Abra o Lotties: o sono tem começo e fim nas horas dos toques.
21. Com o Mãos livres **desligado**: toque em **Falar** > desbloqueie > o Lotties abre em Ajustes > Experimental com a
    frase "O botão Falar do widget da tela bloqueada usa o Mãos livres..." e não ouve nada.
22. Com o Mãos livres ligado e a escuta de "lótis" desligada: toque em **Falar** > desbloqueie > o Lotties abre no Mãos
    livres já ouvindo; diga "fralda de cocô": ela é anotada e aparece na tela. Volte para a tela bloqueada sem fechar o
    app e toque em Falar de novo: ouve de novo, uma vez só.
23. Com a escuta de "lótis" **ligada**: toque em **Falar** > desbloqueie > diga "mamadeira de 90". Enquanto ouve, a
    Atividade ao Vivo mostra "Escuta pausada" (anote). Depois do comando ela volta para "Ouvindo", e "lótis, quando foi a
    última mamada" com o celular bloqueado de novo funciona. Repita tocando em Cancelar durante a escuta, e repita
    saindo do app (botão de início) durante a escuta: nos dois casos a escuta de "lótis" volta sozinha (ou só ao abrir o
    Lotties? anote).
24. Pause a escuta ("lótis, pausa a escuta") e toque em **Falar**: o Lotties ouve o comando e a escuta continua pausada.
25. Feche o Lotties à força (deslize para cima no seletor) e toque em **Falar**: o app abre e ouve uma vez só (não duas);
    feche e abra o app pelo ícone: não ouve de novo.
26. Volte para a versão normal (abaixo): os dados estão todos lá.

Também vale anotar: uma ligação, a Siri ou um alarme durante a escuta (a escuta fica pausada; ela volta sozinha ou só
ao abrir o Lotties?).

## O que anotar

Para cada item: o número, a hora, bloqueado ou não, a frase, o que o celular disse, se você ouviu a frase inteira, o
que ficou no registro e na lista "Comandos de voz não anotados", e o nível da bateria no começo e no fim das sessões
longas.

| Item | Hora | Bloqueado? | Frase | O celular disse | Ouviu inteira? | No registro | Na lista "não anotados" | Bateria |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | |

## Relatório

Esta versão **não tem relatório para exportar** (o teste guiado e o relatório ficaram só no protótipo). Mande a tabela
acima e, se ajudar, prints da tela de "Ouvir “lótis”" (a linha de estado) e da lista "Comandos de voz não anotados".
Não mande prints com o nome do bebê.

## Voltar para a versão normal

- No TestFlight: Lotties > **Versões anteriores** (Previous Builds) > instale a última versão normal (o número sem
  ponto, por exemplo 41). Ela substitui a "Lotties Wake". Ou espere a próxima versão normal (número maior) e instale.
- Antes de voltar, abra a "Lotties Wake" com a internet ligada para os comandos que esperam serem anotados e
  sincronizados, e desligue "Ouvir “lótis”" (isso apaga os arquivos dela no iPhone).
- Os dados ficam no mesmo app e devem continuar lá depois da troca (a Apple não garante isso para o TestFlight: confira
  o item 26).
