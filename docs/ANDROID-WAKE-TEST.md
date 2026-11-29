# Teste da palavra de ativação no Android ("lótis")

Roteiro para o dono testar a escuta de "lótis" no Android e mandar um relatório para melhorarmos o reconhecimento.
Desenho e detalhes técnicos: docs/design/51-wake-word.md, seções 3.6 a 3.8 e 6.3 a 6.6.

**O que este teste nunca faz.** Durante o teste guiado e no modo "Só ouvir" o app não registra nada (nenhuma mamadeira,
fralda ou dado do bebê) e não fala nada. Não grava áudio. Não envia nada ao servidor: o relatório só sai do celular se
você tocar em Compartilhar ou Copiar e escolher para onde mandar. O relatório não tem sua conta, o nome do bebê nem dados
da família.

## Instalar a versão de teste

A versão de teste é um APK de depuração montado pelo GitHub. Ele tem o serviço de escuta do Android e as telas da escuta
ligados. Nenhuma versão da Play Store tem isso. Ele usa o servidor de verdade (https://lotties.app) e a sua conta de
sempre.

**Antes de tudo: ele substitui o Lotties da Play Store, não fica ao lado.** Os dois usam o mesmo nome de pacote
(`app.lotties.app`), mas a versão de teste é assinada com outra chave (a chave de depuração do GitHub). Por isso o Android
não instala uma por cima da outra: é preciso **desinstalar o Lotties da Play Store primeiro**. Desinstalar apaga o que o
app guarda no celular: o que ainda não foi enviado ao servidor se perde. Então:

1. No Lotties da Play Store, abra o app com internet e confira que tudo foi sincronizado (sem aviso de itens esperando
   envio). Se quiser uma cópia extra (dono ou pai/mãe do bebê), exporte um backup em Ajustes.
2. Desinstale o Lotties (segure o ícone > Desinstalar). O que está no servidor continua lá.

**Baixar o APK.**

3. No GitHub, abra o repositório > **Actions** > **Android compile check** e escolha a execução mais recente do ramo
   `feat/wake-measure` (PR #142) com tudo verde. Se não houver uma dos últimos 7 dias (o arquivo expira), peça ao
   desenvolvedor para rodar de novo, ou use **Run workflow** nesse ramo.
4. No fim da página da execução, em **Artifacts**, baixe **`android-debug-apk-wake-word`** (atenção: não o
   `android-debug-apk`, que não tem a escuta). Vem um `.zip` com o arquivo `app-debug.apk` dentro.
   Pelo computador também dá: `gh run download <número da execução> -n android-debug-apk-wake-word`.
5. Passe o `app-debug.apk` para o celular (cabo, Drive, e-mail para você mesmo) e toque nele. O Android pede para
   permitir "instalar apps desconhecidos" para o app que abriu o arquivo (Arquivos, Chrome, Drive): permita só para essa
   instalação. Ou, com o celular no cabo e a depuração USB ligada: `adb install app-debug.apk`.
6. Abra o Lotties e entre na sua conta: os dados do servidor voltam para o celular.

**O que muda nessa versão.** Ela funciona como o app normal (o que você registrar com toques vai para o servidor como
sempre), mas sem as notificações por push (a versão de teste não tem a configuração do Firebase). Cada APK novo do GitHub pode vir com outra chave
de depuração: se o Android recusar a atualização ("app não instalado"), confira a sincronização, desinstale e instale o
novo.

**Voltar para a Play Store.** Confira a sincronização, desinstale a versão de teste e instale o Lotties pela Play Store
de novo. O que não tinha sido enviado ao servidor se perde.

**Modelo de fala.** O app baixa o modelo de fala do nosso servidor. Isso só funciona depois que o servidor for publicado
com os modelos ligados (`WAKE_MODEL=true`, docs/DEPLOY.md "Wake word model"). Em 29/11/2026 ele ainda não servia os
modelos: o download falha com erro até isso ser feito.

## Antes de começar

1. Instale a versão de teste como acima.
2. Entre na sua conta e ligue **Ajustes > Experimental > Mãos livres**.
3. Logo abaixo, ligue **Ouvir “lótis”**: leia a explicação, marque as duas caixas e toque em Ligar. Permita o microfone e
   as notificações.
4. Escolha o idioma da escuta (Português para "lótis", English para "Lotties") e baixe o modelo de fala (cerca de 33 MB
   em português, 41 MB em inglês; de preferência no Wi-Fi).
5. Deixe a bateria acima de 15 % ou o celular no carregador: abaixo disso, fora do carregador, a escuta para sozinha.

## 1. Teste guiado (uns 10 minutos)

1. Em **Ajustes > Experimental > Mãos livres** toque em **Abrir o Mãos livres** (a página `/lab/voice`) e escolha o modo
   **Ativação** no topo.
2. Se quiser que o relatório mostre o que o celular entendeu depois da palavra, ligue **Colocar no relatório o que o
   celular entendeu**. Atenção: pessoas falando por perto também podem ser escritas. Esse texto fica só na memória do
   celular e só vai para o relatório que você compartilhar. Sem essa opção o relatório tem só códigos (por exemplo
   "mamadeira 120 ml"), nunca as palavras.
3. Toque em **Começar o teste guiado**. O app liga a escuta no modo só ouvir (mesmo que nos Ajustes você tenha escolhido
   registrar) e mostra uma frase por vez:
   - **w1 a w6**: diga só a palavra ("lótis"; na w6, "peça ao lótis").
   - **c1 a c10**: a palavra e o comando, por exemplo "lótis, mamadeira de 120 ml" (c3) e "lótis, mamadeira de 4
     onças" (c4). Nada é registrado: o relatório só diz o que o app *teria* feito.
   - **n1 a n5**: frases que **não** podem ativar ("lotes de terreno", "loteria", "olha o pote", "a flor de lótus",
     "comprei um lote").
   - **s1**: fique em silêncio, ou deixe a TV ligada, por 60 segundos.
4. Depois de dizer cada frase, espere um ou dois segundos e toque em **Próxima**. A tela mostra se ativou e com qual
   grafia ("lotes", "lótus"... é normal, é como o reconhecedor escreve). Use **Repetir** para tentar de novo a mesma
   frase (as duas tentativas ficam no relatório) e **Pular** se não puder dizer uma.
5. No fim toque em **Encerrar teste**: a escuta que o teste ligou para.
6. Se der tempo, repita com variações e anote qual foi em cada rodada (o relatório separa as rodadas pela hora de início):
   - a meio metro, em silêncio;
   - a um ou dois metros, com a voz baixa da noite;
   - com a TV ou um ruído branco ligado;
   - com a tela bloqueada (comece o teste, bloqueie o celular, diga as frases olhando a lista em outro lugar; ao
     desbloquear, toque em Próxima para cada uma: o relatório guarda se a tela estava bloqueada na hora da ativação);
   - com o celular no bolso ou numa bolsa.
7. Para testar em inglês, troque o idioma da escuta nos Ajustes e repita (as frases passam a ser "Lotties, wet
   diaper", "Lotties, bottle of 4 ounces", "lots of fun", "a lottery ticket"...).

## 2. Duas noites no modo só ouvir

O objetivo é contar ativações falsas (TV, conversa, choro) quando ninguém fala com o celular.

1. Nos Ajustes da escuta ligue **Só ouvir (teste)** e escolha o limite (por exemplo 12 horas).
2. À noite toque em **Começar a ouvir** e deixe o celular onde ele fica normalmente (a notificação mostra que está
   ouvindo). Não diga "lótis" de propósito: queremos só as ativações que acontecem sozinhas. Se disser, anote a hora.
3. Uma noite **fora do carregador** (para medir a bateria) e outra como for mais natural. Anote se a TV ficou ligada e
   por quanto tempo.
4. De manhã toque em **Parar** (ou deixe o limite parar sozinho). Os contadores ficam guardados no celular, para esta
   conta, até você zerar, desligar a escuta ou sair da conta. Na segunda noite eles continuam somando, com uma linha por
   noite no relatório.
5. Em Abrir o Mãos livres > **Ativação** > **Contadores do modo só ouvir** você vê: tempo ouvindo, ativações (e por hora),
   quantas teriam sido comandos, quase ativações que o celular ignorou, pausas, paradas, erros, bateria e tempo de
   processador. Os contadores nunca têm som nem palavras.

Durante o teste guiado os contadores ficam parados (o teste diz "lótis" de propósito). Para começar do zero, toque em
**Zerar os contadores**.

## 3. Ver, copiar e mandar o relatório

1. Em Abrir o Mãos livres > **Ativação** toque em **Ver o relatório**. O relatório aparece na tela antes de sair do celular:
   leia. Se você ligou a opção do texto, um aviso no topo lembra que pode haver falas de outras pessoas.
2. Toque em **Compartilhar** para mandar o arquivo de texto (`lotties-wake-report-AAAAMMDD-HHMMSS.txt`) pelo app que
   quiser (e-mail, WhatsApp, Drive), ou em **Copiar** e cole numa mensagem.
3. Ao tocar em **Fechar**, o arquivo temporário do compartilhamento é apagado (e, se o app fechar antes, ele é apagado
   na próxima vez que o app abrir).
4. Mande o relatório para o desenvolvedor com as suas anotações (onde estava o celular, TV ligada, bolso, tela
   bloqueada). O relatório tem: a versão do app, o modelo do celular e a versão do Android, o idioma, o estado da escuta,
   cada etapa do teste (ativou ou não, grafia, confiança, tempo até ativar, o que o app teria feito) e os contadores. Ele
   usa o mesmo formato (`lotties-wake-guided` 1) do relatório do protótipo do iPhone, para os dois serem lidos juntos.

## O que só dá para ver no celular

- Se o celular ouve "lótis" com a tela bloqueada e no bolso, e quantas vezes a TV ativa sem querer.
- Se o "tempo de processador" e a bateria por hora fazem sentido (o tempo de processador é do app inteiro, não só da
  escuta; a bateria é a que o Android informa, de 1 em 1 %).
- Se a tela "bloqueada" do relatório bate com o que aconteceu (o Android informa se a tela de bloqueio estava aparecendo
  na hora da ativação).
- O modelo do celular no relatório vem do navegador interno do app e pode aparecer genérico (por exemplo "K").

## Desligar

- **Parar** na notificação ou no app para a escuta.
- **Desligar a escuta neste celular** (nos Ajustes da escuta) apaga os modelos de fala, os contadores e os resultados do
  teste guiado. Sair da conta apaga tudo também.
