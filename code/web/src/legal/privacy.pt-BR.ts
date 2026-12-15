import type { PolicyDocument } from './policyTypes';

/*
 * A política de privacidade em português (a versão principal para o Brasil). Os fatos por trás de cada
 * frase: docs/design/33-privacy-audit.md. Uma mudança de sentido aqui pede a mesma mudança em
 * privacy.en.ts, nova versão e data em privacyPolicy.ts e a auditoria atualizada. Links e `{valores}`:
 * policyTypes.ts.
 */
export const privacyPtBR: PolicyDocument = {
  locale: 'pt-BR',
  summary: {
    title: 'Em resumo',
    groups: [
      {
        title: 'O que coletamos',
        items: [
          'Sua conta de acesso: nome, e-mail e senha, guardados pelo nosso próprio servidor de login.',
          'O que você e as pessoas que você convida registram sobre o bebê, inclusive informações de saúde, como remédios e vacinas.',
          'O que o serviço precisa para funcionar: as configurações de lembretes, se você ativá-los, o token de push do app de iOS ou de Android enquanto ele mostra um widget do Lotties, e registros técnicos.',
          'Se você ligar o Monitor de choro: o microfone, analisado só no seu aparelho e nunca gravado; só ficam salvos os períodos de choro detectados.',
          'Se você ligar o modo mãos livres, experimental, em um app de celular: sua voz, pelo microfone, transformada em texto pelo reconhecimento de fala do próprio celular, no aparelho, para registrar o que você fala (como uma mamadeira ou uma troca de fralda) e, no teste guiado, para testar o quanto o app entende comandos falados; o Lotties não grava nem envia o áudio nem o texto, e os registros que ele faz ficam marcados como feitos pelo Mãos livres. É opcional, fica desligado até você ligar, e você pode desligar quando quiser.',
          'Se você ligar a estimativa de descanso, que é opcional: seus horários de trabalho e da noite e o fuso horário; a estimativa é calculada quando você pede, aparece só para você e nunca é guardada.',
        ],
      },
      {
        title: 'O que não fazemos',
        items: [
          'Nada de publicidade, de ferramentas de análise ou rastreamento, nem de venda de dados.',
          'Nada de orientação médica: o Lotties não é um dispositivo médico.',
          'Seus dados só chegam a outras empresas quando você usa um recurso que depende delas, como lembretes, os widgets dos apps ou a Alexa.',
        ],
      },
      {
        title: 'Seus principais direitos',
        items: [
          'Baixar seus dados: [Central > Exportar dados](/hub/export).',
          'Excluir sua conta e seus dados: [Ajustes > Conta e dados](/settings#account).',
          'Perguntar, corrigir ou reclamar: [fale com a gente](#privacy-contact) ou com a ANPD.',
        ],
      },
    ],
  },
  sections: [
    {
      id: 'controller',
      title: 'Quem é o responsável',
      blocks: [
        {
          kind: 'p',
          text: 'O Lotties foi criado para ajudar pais e mães a atravessar a jornada de criar um bebê sem o peso de ferramentas de acompanhamento caras e assinaturas. Ele existe porque acreditamos que toda família merece acesso às mesmas ferramentas que usamos para nossos próprios filhos, livre de barreiras de custo.',
        },
        {
          kind: 'p',
          text: 'Esta política explica como o serviço Lotties, em lotties.app, e os apps para iOS e Android tratam dados pessoais. Responsável por esses dados (o controlador, nos termos da Lei Geral de Proteção de Dados, a LGPD): {controller}.',
        },
        {
          kind: 'p',
          text: 'Contato: {contact}. Encarregado pelo tratamento de dados pessoais: {dpo}.',
        },
        {
          kind: 'p',
          text: 'O Lotties funciona em servidores que o mantenedor opera em um home lab, com equipamento próprio, e não em um provedor de nuvem: o app, o banco de dados e o servidor de login (Keycloak).',
        },
        {
          kind: 'p',
          text: 'O Lotties é software livre e de código aberto (AGPL-3.0). Qualquer pessoa pode rodar a própria cópia a partir do [código-fonte]({repoUrl}). Uma cópia mantida por outra pessoa é responsabilidade de quem a opera, com os próprios termos de privacidade; esta política vale só para lotties.app.',
        },
      ],
    },
    {
      id: 'data',
      title: 'O que coletamos e por quê',
      blocks: [
        {
          kind: 'p',
          text: 'Coletamos apenas o que os recursos que você usa precisam. A tabela mostra cada tipo de informação, o que ela inclui e para que a usamos.',
        },
        {
          kind: 'table',
          id: 'data',
          caption: 'Informações que o Lotties trata',
          columns: ['Informação', 'O que inclui', 'Para que usamos'],
          rows: [
            {
              id: 'account',
              cells: [
                'Sua conta de acesso',
                'Os dados com que você se cadastra no nosso servidor de login (Keycloak), como nome e e-mail, e sua senha, que o Keycloak guarda apenas de forma protegida (um hash irreversível). O servidor do Lotties guarda só um identificador interno, o seu nome de exibição (opcional, você pode apagá-lo) e, se você quiser, um rótulo de papel como Mãe, Pai ou Amigo; ele nunca lê o seu e-mail. O app no seu aparelho recebe seu nome e e-mail do servidor de login. Guardamos também a sua escolha de unidades de medida (automática, métrica ou americana), que só muda como as quantidades aparecem para você; os registros continuam em unidades métricas.',
                'Para você entrar nos seus aparelhos e para mostrar seu nome às pessoas com quem você compartilha um bebê.',
              ],
            },
            {
              id: 'consent',
              cells: [
                'Seus registros de consentimento',
                'Quando você aceita os termos de uso e esta política: seu identificador interno de usuário, a versão que você aceitou, a data e a hora, o idioma em que você leu e se você declarou ser pai, mãe ou responsável legal da criança ou um adulto autorizado por eles. O mesmo para cada recurso opcional que você liga ou desliga (lembretes, a skill da Alexa, assistentes de IA, ouvir “lótis”). Sem endereço IP e sem dados do aparelho.',
                'Para comprovar que você consentiu, para pedir de novo depois de uma mudança relevante e para guardar as escolhas opcionais que você fez. Apagados junto com a sua conta.',
              ],
            },
            {
              id: 'babyProfile',
              cells: [
                'O perfil do bebê',
                'O nome é opcional: você pode dar ao bebê só um rótulo (Bebê, Menina, Menino ou um texto que você escolher) e acrescentar um nome de verdade quando quiser. A data de nascimento é guardada apenas como a semana de nascimento (a segunda-feira daquela semana); bebês cadastrados antes mantêm a data exata até você editá-la ou escolher guardar só a semana. Se você preencher, dados de vacinação: a rede que vocês usam (pública, ou também particular), as semanas de gestação ao nascer e se a mãe tomou a vacina contra o VSR na gravidez.',
                'Para mostrar idades e a rotina do dia, e o calendário de vacinas adequado ao seu bebê.',
              ],
            },
            {
              id: 'records',
              cells: [
                'Registros do dia a dia',
                'O que você e as pessoas que você convida registram: sono, mamadas e mamadeiras (quantidades, a fórmula usada), fraldas, banhos, tempo de bruços e ao ar livre, choro, marcos do desenvolvimento, as anotações que você faz nos registros, seus próprios tipos de registro e cronômetros em andamento.',
                'É para isso que o app existe: manter o histórico, sincronizá-lo entre aparelhos e pessoas e calcular resumos e estimativas para você.',
              ],
            },
            {
              id: 'health',
              cells: [
                'Informações de saúde do seu bebê',
                'Remédios e receitas que você cadastra e as doses dadas, temperaturas, sintomas, dor de barriga, regurgitação, dentição, peso, comprimento e perímetro cefálico, vacinas (data, local, lote, quem aplicou), consultas (horário, local, médico, anotações, resultado), fórmulas e as notas e sugestões de um médico que você convidou.',
                'Para manter o histórico de saúde do bebê, mostrar os horários de remédios e vacinas a partir do que você cadastrou e enviar os lembretes que você ativar. São dados pessoais sensíveis pela LGPD.',
              ],
            },
            {
              id: 'predictionAccuracy',
              cells: [
                'Precisão das estimativas',
                'Quando alguém que pode ver um bebê abre as estimativas dele no app (como quando o próximo sono, a próxima mamada ou a próxima fralda podem acontecer), ou quando um registro recente é feito para o bebê por qualquer meio (o app, um assistente de voz, um widget ou um atalho), nosso servidor calcula as estimativas e guarda, para cada uma: o identificador interno do bebê, o tipo de registro, o horário do registro a partir do qual ela contou (e, num dado calculado depois a partir de registros já feitos, o horário do registro em que ele foi calculado), o horário esperado com o horário mais cedo e o mais tarde em que pode acontecer, numa mamada a faixa de quantidade de mamadeira esperada, quantos registros anteriores ela usou, a versão do método, a faixa de idade do bebê (como 0 a 3 meses) e a parte do dia. Quando o próximo registro desse tipo é feito, ou o horário dele é corrigido, são acrescentados o horário real e a diferença em minutos, com quanto o horário real ficou fora da faixa de horários esperada e se a estimativa acertou (dentro da faixa), errou ou não foi avaliada; numa mamadeira terminada, também a quantidade tomada, quanto ela ficou fora da faixa esperada e se isso acertou. O registro também pode guardar uma resposta sobre se a estimativa acertou, embora o app não peça essa resposta hoje. Esses registros também podem ser calculados depois, a partir de registros já feitos. Numa estimativa guardada quando um registro é feito, dia e noite são lidos no fuso horário salvo nas configurações de notificação de quem fez o registro ou, sem ele, dos outros familiares do bebê; se não houver um único fuso conhecido, nada é guardado nesse momento. Eles não têm nome, nota nem identificador de conta, não aparecem no app e não fazem parte do arquivo exportado nem do backup; você pode pedi-los a nós (veja [Seus direitos](#privacy-rights)). Eles não são combinados com registros de outras famílias.',
                'Para conferir o quanto as estimativas chegam perto do que realmente aconteceu, para que as estimativas mostradas a você continuem precisas. Eles são calculados a partir dos registros acima (registros do dia a dia e, numa estimativa sobre a dose de um remédio, informações de saúde).',
              ],
            },
            {
              id: 'careProviders',
              cells: [
                'Médicos e clínicas que você salva',
                'Nome, especialidade, registro profissional (como o CRM), clínica, endereço, telefone, WhatsApp, e-mail, site e anotações dos profissionais e locais que você adicionar.',
                'Para ter os contatos à mão e preencher consultas mais rápido.',
              ],
            },
            {
              id: 'doctorProfile',
              cells: [
                'Perfil de profissional de saúde',
                'Se você declarar que é profissional de saúde: sua especialidade (o único campo obrigatório) e, se quiser, seu nome e seu número de registro. As famílias veem seu nome e seu registro só nos campos que você escolher compartilhar; senão, veem apenas a especialidade. É autodeclarado: o Lotties não verifica.',
                'Para que as famílias que convidam você como médico(a) do bebê saibam quem você é.',
              ],
            },
            {
              id: 'sharing',
              cells: [
                'Compartilhamento e papéis',
                'Quem participa de cada bebê e com qual papel, as seções compartilhadas com cada médico e os convites (um convite é um link que você mesmo envia; guardamos só um resumo criptográfico irreversível dele, o papel e quando ele vence).',
                'Para compartilhar um bebê só com quem você escolher, com o acesso que você escolher.',
              ],
            },
            {
              id: 'accessLog',
              cells: [
                'Registro de acessos de médicos',
                'Quando um médico que você convidou abre os dados do seu bebê: quem, com qual papel e quando (no máximo um registro por hora).',
                'Para que o titular do bebê veja quando cada médico consultou os dados.',
              ],
            },
            {
              id: 'notifications',
              cells: [
                'Lembretes',
                'Se você ativar as notificações em um aparelho: o endereço de push que o seu navegador nos dá e as chaves dele, um nome do aparelho (como "Chrome no Android"), idioma, fuso horário, horário de silêncio, os lembretes escolhidos e um registro de envio (identificadores, tipo, horário e situação, nunca o texto).',
                'Para enviar os lembretes que você pediu, no seu horário local.',
              ],
            },
            {
              id: 'widgetUpdates',
              cells: [
                'Atualização dos widgets (apps de iOS e Android)',
                'Só no app de iOS ou de Android, enquanto houver um widget do Lotties na tela inicial (ou, no app de iOS, na tela de bloqueio): o token de push que a Apple ou o Google dá ao app nesse aparelho, qual dos dois é, na Apple se é uma versão de desenvolvimento, quando ele foi registrado e renovado pela última vez, quando enviamos para ele pela última vez, se os envios falharam e quando e por que ele foi desativado. Nenhum nome ou modelo de aparelho.',
                'Para avisar o app nos seus outros aparelhos, e nos da sua família, que algo mudou nos registros de um bebê, para que ele atualize os widgets. A mensagem não leva conteúdo: o app então busca as mudanças pela conexão normal com a gente.',
              ],
            },
            {
              id: 'cryMonitor',
              cells: [
                'Monitor de choro (opcional, app web)',
                'Só se você ligar o Monitor de choro em um aparelho: o microfone desse aparelho escuta enquanto a página do monitor está aberta. O som é analisado nesse aparelho, mais ou menos um segundo por vez, e descartado na hora: nunca é gravado, guardado ou enviado, nem para nós. O que fica salvo é um período de choro no registro (quando começou e terminou, marcado como detectado automaticamente) e, se você responder, se o bebê estava mesmo chorando. O modelo de sons e o programa dele vêm do nosso próprio servidor; nenhuma outra empresa participa. No aparelho: que você concordou, quando e com qual versão do texto, e a sensibilidade escolhida.',
                'Para perceber o choro e registrá-lo para você, e para avisar os familiares que ligaram essa notificação. Suas respostas tiram os alarmes falsos dos padrões e das estatísticas.',
              ],
            },
            {
              id: 'handsFree',
              cells: [
                'Modo mãos livres (opcional, experimental, apps de celular)',
                'Só nos apps de iOS e Android: o Mãos livres não está no app web. É um recurso experimental, desligado até você ligá-lo em Ajustes > Experimental > Mãos livres (experimental), depois de uma tela que o explica; se você tinha ligado o teste de voz anterior, que não registrava nada, ou uma versão anterior do Mãos livres, que não pausava nem retomava, ele pergunta de novo. Serve para registrar falando, para parar, pausar ou retomar um cronômetro em andamento, para responder quatro perguntas (quando foi a última mamada, quanto leite tinham as mamadeiras terminadas de hoje, quando foi a última troca de fralda e o sono em andamento ou o último) e, no teste guiado, para testar o quanto o app entende comandos falados. Ao ligar, nenhuma permissão é pedida: o app só pede o microfone e, no iPhone, o reconhecimento de fala quando você toca para falar e a permissão ainda não foi dada. O microfone só escuta depois que você toca para falar, até a frase terminar ou você cancelar; sair da tela ou do app também o desliga. O que você fala é transformado em texto pelo reconhecimento de fala do próprio celular, que o Lotties pede para funcionar no próprio aparelho (modo no aparelho); se o celular não consegue fazer isso no idioma, o app avisa e não usa um servidor no lugar. No Android, se o idioma estiver faltando, um botão nos detalhes técnicos pode pedir ao serviço de fala do próprio celular que o baixe; esse serviço o busca no seu próprio fornecedor (por exemplo, o Google), e o Lotties não envia a ele nenhum áudio nem texto. O som nunca é gravado, guardado ou enviado pelo Lotties, nem para nós. O texto reconhecido fica na memória do app, nessa tela, até você sair dela; o que você fala em Falar nunca é guardado, enviado nem exportado. Quando o app entende um comando (uma mamadeira e a quantidade, uma mamada no peito e o lado, um sono, um despertar, uma troca de fralda), ele registra na hora, para o bebê da tela, um registro comum, igual a um toque: guardado no celular e enviado ao nosso servidor na próxima sincronização, para as pessoas que veem esse bebê. Esses registros ficam marcados como feitos pelo Mãos livres; a marca tem só a palavra “handsfree”. Ele pode parar uma mamada no peito ou um sono em andamento (com os despertares noturnos), e pausar ou retomar uma mamada no peito, uma mamadeira, um sono ou um despertar noturno em andamento, inclusive um que outra pessoa começou, sem mudar mais nada do que alguém registrou; esse registro fica marcado como alterado pelo Mãos livres. Ele nunca apaga o que outra pessoa registrou; “desfazer” remove só o último registro que ele mesmo fez naquele celular, em até 60 minutos e só se ninguém o mudou, do mesmo jeito que apagar no app. Ele nunca registra remédio. No teste guiado, em que você lê frases de teste fixas, nada é registrado, e os resultados só saem do celular se você exportar o arquivo de resultados e escolher para onde enviá-lo. O arquivo tem as frases de teste, o texto que o celular reconheceu em cada uma (com as alternativas, a confiança e os tempos) e como o app o entendeu, o resumo, a versão do app e o que o celular informa sobre o reconhecimento de fala (plataforma, versão do sistema, idiomas, situação das permissões); nunca a sua conta, nenhum dado do bebê nem o que você falou em Falar. Frases extras: de vez em quando o Lotties pode publicar outras formas de dizer estes comandos (por exemplo “fralda de caca” para uma fralda de cocô), uma lista igual para todos. Os apps de celular que têm o Mãos livres a baixam do nosso próprio servidor com o seu login de sempre, no máximo mais ou menos uma vez por hora quando há internet; nada sobre você, o bebê ou o que você falou é enviado nesse pedido. Ela fica no celular até uma lista mais nova a substituir ou você sair da conta (no iPhone, uma cópia também vai para o arquivo que o celular bloqueado lê, abaixo), e o app a mostra em Comandos de voz, “Também entende”. Uma frase adicionada só pode significar um comando que o app já tem, nunca um remédio, desfazer ou apagar, e o tocar para falar usa só as que o Lotties já confirmou e as perguntas. A lista não tem dados pessoais; quem da equipe do Lotties adicionou ou publicou cada frase fica registrado no nosso servidor, e esse vínculo com a pessoa é removido se a conta dela for apagada. Usar é opcional: não usar não muda nada no resto do app. Você pode desligar quando quiser: é só desligar em Ajustes ou tirar a permissão do microfone (e, no iPhone, a do reconhecimento de fala) do Lotties nos ajustes do celular. Sair da conta também o desliga. Ouvir “lótis” (em inglês, “Lotties”) é uma parte experimental do Mãos livres que está sendo preparada para o app de Android e para o app de iPhone; ainda não está disponível ao público. Onde o app a tiver, ela fica desligada até você ligá-la em Ajustes > Experimental > Mãos livres, depois de uma tela que explica e de duas caixas que você marca (que o app ouve o tempo todo enquanto estiver ligado, e que você vai avisar as pessoas da casa); o app registra esse consentimento opcional. No Android, ela pede as permissões de microfone e de notificações, e baixa um modelo de fala uma vez do nosso próprio servidor (cerca de 33 MB para português, cerca de 41 MB para inglês); nada sobre você ou o bebê é enviado com esse download. Começada com um toque, ela ouve pelo microfone, com a tela bloqueada também, até você parar ou pausar, acabar o tempo que você escolheu, a bateria ficar baixa ou você sair da conta, e, no Android, uma notificação aparece o tempo todo. O som é analisado dentro do app Lotties no celular para notar “lótis” e depois o comando; no Android, para o comando, o reconhecimento de fala do próprio celular pode ser usado, só no modo do aparelho. O som nunca é gravado, guardado nem enviado, e o texto reconhecido é descartado assim que o comando é entendido, a não ser que você escolha mantê-lo para o relatório de um teste guiado (abaixo). Qualquer pessoa perto do celular, e a TV, é ouvida e pode dar um comando. O que ela entende é registrado e marcado como feito pelo Mãos livres, como acima; com “Perguntar antes de anotar”, que fica ligado a não ser que você o desligue, todo comando só é registrado depois que o celular o repete e você diz “sim”; com ele desligado, alguns comandos (desfazer, um cronômetro que outra pessoa começou, uma quantidade fora do comum, uma frase que pode ser uma pergunta, uma frase que o Lotties adicionou há pouco) ainda só são registrados depois que você diz “sim”, e o celular responde com uma frase curta. Diferente do tocar para falar, ela pode registrar que o remédio foi dado (“dei o remédio”), só quando há exatamente um remédio cadastrado pela sua família ativo com dose fixa e sempre só depois que você diz “sim”, copiando o remédio, a receita e a dose cadastrados como faz o botão “Dar agora” do app, sem calcular, conferir ou sugerir nada; e pode ler os seus próprios lembretes de remédio (quantos estão pendentes e o próximo horário). Ela nunca diz o nome de um remédio, uma quantidade ou uma unidade. Se você escolher só sinais sonoros, o celular não fala nenhuma frase, então com “Perguntar antes de anotar” ligado nada é registrado. No celular ficam suas escolhas para ela, os modelos de fala e como terminou a última escuta (um horário e um motivo, nunca nenhum som): desligar apaga os modelos e esse registro, e sair da conta apaga tudo. No app de Android, para testá-la, há um teste guiado, em que você lê em voz alta frases fixas, e um modo só ouvir; nos dois, nada é registrado e nada é dito. No modo só ouvir, o app pode guardar contadores no celular: quanto tempo ouviu, quantas vezes e quando ativou e com qual grafia da palavra, o que teria feito, pausas, paradas e erros, o nível da bateria e o tempo de processador do app; nunca nenhum som nem palavra. Eles ficam até você zerá-los, desligar ou sair da conta. Os resultados do teste guiado ficam na memória do app até você apagá-los, fechar o app ou sair da conta. Os dois só saem do celular em um relatório que você vê antes e depois compartilha ou copia você mesmo, para onde escolher: ele tem a versão do app, o modelo do celular e a versão do Android, as frases e os resultados do teste e os contadores, nunca sua conta nem dados de bebê. O que o celular entendeu nas etapas do teste só entra nele se você ligar uma opção para isso, e qualquer pessoa falando por perto pode estar nesse texto. No iPhone, ela pede só o microfone, sem notificação: o iOS mostra o indicador de microfone enquanto ela ouve. Se você escolher só sinais sonoros, o que o celular não falou (a resposta, ou que nada foi anotado) aparece no lugar como uma notificação silenciosa feita no próprio iPhone, que substitui a anterior e não é enviada a lugar nenhum; ela só aparece se o Lotties puder mostrar notificações (na primeira vez, o iOS pergunta a você; dá para recusar ou desligar depois nos ajustes do celular), os ajustes do seu iPhone decidem se o texto aparece na tela bloqueada, e ela é removida quando você sai da conta, troca de conta ou desliga o modo. Os modelos de fala vêm dentro do app, então nada é baixado, e o reconhecimento de fala do próprio celular não é usado. Depois de uma pergunta o celular dá um bipe, e o seu “sim” só é ouvido depois do bipe; por enquanto ela usa o alto-falante e o microfone do próprio celular, não AirPods nem outros fones Bluetooth. Uma ligação, a Siri ou um alarme a pausam, e a escuta pode voltar só quando você abrir o Lotties. Para que um comando possa ser entendido e respondido com a tela bloqueada, o app guarda dois arquivos no iPhone, no seu próprio espaço e fora dos backups do celular: uma cópia do que os comandos precisam dos registros recentes do bebê selecionado (os cronômetros em andamento, as últimas mamadas, sonos e trocas de fralda, as mamadeiras de hoje, a fórmula atual, quais remédios cadastrados estão ativos, como códigos internos sem nome nem dose, e o número de lembretes de remédio pendentes com o horário do próximo; nunca uma observação) junto com a lista de frases extras descrita acima, e os comandos entendidos que esperam até o Lotties estar aberto na tela. Um comando que espera tem o que foi entendido (o tipo e os valores, como uma mamadeira de 120 ml) e quando foi dito, nunca as palavras nem o som. Quando o Lotties está aberto, cada um é conferido com o registro e anotado como qualquer outro registro, enviado ao nosso servidor na próxima sincronização; nada mais é enviado a nenhum servidor. Um comando que não pode mais ser anotado como o celular disse (por exemplo, alguém já terminou aquele sono) não é anotado: ele aparece na lista “Comandos de voz não anotados” daquele iPhone, com o tipo, os valores, o horário e o motivo, até você removê-lo. Desligar ou sair da conta apaga os dois arquivos e a lista; se a sua sessão expirar, eles ficam no iPhone até você entrar de novo com a mesma conta (entrar com outra conta os apaga). O teste guiado e o modo só ouvir não existem no iPhone. Conferir os registros: em um app de celular, para um registro feito pelo mãos livres, você pode dizer no app se ele foi anotado certo (Certo, Errado, ou o que deveria ter sido), e um botão “Falei e nada aconteceu” anota que uma tentativa de chamada não anotou nada. O app guarda essas respostas só nesse celular, por conta, em uma lista de no máximo 500 linhas com o tipo de registro, se veio da escuta de “lótis” ou do toque e fala, se um “sim” foi pedido e respondido, a sua resposta e quando, e a plataforma e o idioma; para “nada aconteceu”, isso e o horário. Ela nunca guarda o que foi dito ou ouvido, a quantidade ou o horário que o registro anotou (só quando foi falado ou conferido), uma observação, um bebê ou uma pessoa, nem qualquer som. A lista não é sincronizada, não vai para o arquivo de backup nem para a exportação do Lotties e não é enviada a lugar nenhum. Ela só sai do celular se você tocar em “Compartilhar resultados” e escolher, na folha de compartilhamento do celular, para onde enviar o relatório em texto, ou tocar em “Copiar resultados” para copiá-lo; o relatório traz contagens, taxas, a versão do app, a plataforma, o idioma e as linhas, e nenhuma conta, bebê ou texto. O arquivo do relatório que o app grava no próprio cache para compartilhar é removido quando você toca em “Limpar resultados”, compartilha de novo, sai da conta, troca de conta ou apaga a sua conta. Usar é opcional: não usar não muda mais nada no app.',
                'Para registrar falando, parar, pausar ou retomar cronômetros em andamento e responder quatro perguntas sobre o seu registro, como recurso experimental, e para você testar o quanto o app entende comandos falados. O áudio e o texto reconhecido nunca são enviados aos nossos servidores; os registros que ele faz são guardados e sincronizados como os que você toca.',
              ],
            },
            {
              id: 'assistants',
              cells: [
                'Assistente de voz (Alexa)',
                'O bebê que você escolhe para os comandos de voz (Ajustes > Assistentes de voz) e, se você ativar e vincular a skill do Lotties na Alexa, em cada pedido vindo da Amazon o comando e seus valores (como "mamadeira" e "120 ml", uma temperatura, um nível de dor de barriga de 1 a 5, um sintoma ou marco escolhido de uma lista fixa, ou o nome de um medicamento que você cadastrou quando diz que deu uma dose), o idioma e um token de acesso da sua conta.',
                'Para registrar, responder perguntas e ler de volta os lembretes de medicamentos que você cadastrou, por voz.',
              ],
            },
            {
              id: 'rest',
              cells: [
                'Estimativa de descanso (opcional, desligada por padrão)',
                'Só se você ligar a estimativa de descanso para você em Insights (aba Descanso): seus horários de trabalho, o horário da noite, o fuso horário e dois números de minutos que você pode mudar e, se você escolher responder "Você já acordou para o dia?", o horário em que disse que levantou naquela noite. Quando você abre a estimativa, o nosso servidor lê o registro do bebê (os sonos e os outros registros da noite) e calcula uma faixa aproximada de quando você pode ter descansado. A estimativa aparece só para você, não é guardada em lugar nenhum e não aparece para outros membros, para o dono, para médicos, para assistentes de voz, nem em exportações ou cópias. É um palpite feito a partir do registro do bebê, não uma medição do seu corpo, e nenhuma outra empresa participa.',
                'Para mostrar a você, e só a você, uma estimativa aproximada de como a noite com o bebê pode ter sido para você.',
              ],
            },
            {
              id: 'technical',
              cells: [
                'Registros técnicos (logs)',
                'O que os nossos servidores registram para funcionar: identificadores internos da conta e do bebê envolvidos, o tipo de ação e o resultado, e erros. O servidor web também registra o endereço de rede (IP) de onde veio cada pedido de página, a página e o tipo de navegador. O texto de uma busca de endereço pode aparecer no registro desse pedido.',
                'Para manter o serviço funcionando, investigar problemas e protegê-lo contra abusos.',
              ],
            },
            {
              id: 'device',
              cells: [
                'No seu aparelho',
                'Uma cópia dos registros dos seus bebês para uso offline, as alterações que ainda não foram enviadas, sua sessão de login e suas preferências.',
                'Para o app funcionar sem conexão e abrir rápido. Veja [Cookies e armazenamento no seu aparelho](#privacy-device-storage).',
              ],
            },
            {
              id: 'backups',
              cells: [
                'Cópias e exportações',
                'Cópias do banco de dados que o mantenedor faz antes de atualizações que o alteram, e os arquivos que você exporta do app.',
                'Para recuperar o serviço se uma atualização falhar, e para você guardar ou levar seus dados.',
              ],
            },
          ],
        },
        {
          kind: 'note',
          text: 'O Lotties não pede sua localização, seus contatos, a câmera nem as fotos. No app web, ele só pede o microfone quando você liga o Monitor de choro em um aparelho, e só o usa enquanto essa página está aberta; o som nunca sai do aparelho. Nos apps de iOS e Android, o microfone (e, no iPhone, o reconhecimento de fala) é opcional e só é pedido se você ligar o modo mãos livres, experimental, em Ajustes e depois tocar para falar, ou, em um app que a tenha, ligar a escuta de “lótis” (no Android ela pede também as notificações); você pode desligá-lo quando quiser em Ajustes ou nos ajustes do celular. O app não tem ferramentas de publicidade, de análise de uso nem de relatório de falhas.',
        },
      ],
    },
    {
      id: 'other-people',
      title: 'Informações sobre outras pessoas',
      blocks: [
        {
          kind: 'p',
          text: 'Parte do que você registra é sobre outras pessoas: os contatos de um médico ou de uma clínica, o médico de uma consulta, a vacina contra o VSR da mãe, nomes em anotações. Registre só o necessário e o que você tem o direito de compartilhar, e mantenha as informações corretas. Você é responsável por elas.',
        },
        {
          kind: 'p',
          text: 'A lista de Médicos e clínicas é para contatos; informações de saúde ficam nos registros do próprio bebê.',
        },
        {
          kind: 'p',
          text: 'O microfone do Monitor de choro também ouve outras pessoas no quarto, como uma babá ou visitas. Nada é gravado nem guardado, mas avise essas pessoas quando ele estiver ligado.',
        },
      ],
    },
    {
      id: 'legal-bases',
      title: 'Por que podemos usar esses dados (bases legais)',
      blocks: [
        {
          kind: 'p',
          text: 'A LGPD só permite tratar dados pessoais com uma base legal. Estas são as nossas:',
        },
        {
          kind: 'list',
          items: [
            'Sua conta, seus registros e o compartilhamento com as pessoas que você convida: execução do serviço que você pediu (LGPD, art. 7º, V).',
            'Informações de saúde do seu bebê (dados sensíveis): seu consentimento para essa finalidade (art. 11, I). Você o dá ao escolher registrar essas informações no app, para manter o histórico da criança. Você pode revogá-lo quando quiser, apagando esses registros ou a sua conta.',
            'Compartilhamento com um médico que você convida: seu consentimento específico, dado ao criar o convite e escolher as seções que o médico verá (art. 11, I). Você pode mudar as seções ou encerrar o acesso a qualquer momento.',
            'Atualização dos widgets: execução do que você pediu ao adicionar um widget do Lotties no app de iOS ou de Android, um widget que se mantém atualizado (art. 7º, V). A mensagem não leva conteúdo, e sair da conta, ou tirar os widgets e abrir o app, interrompe o envio.',
            'Recursos opcionais que você ativa (lembretes, a skill da Alexa, a busca de endereço): seu consentimento (art. 7º, I, e art. 11, I quando o lembrete for de um remédio ou de uma vacina). Para revogá-lo, desative o recurso ou desvincule a skill.',
            'A estimativa de descanso: seu consentimento, dado quando você a liga para você em Insights, porque ela pode revelar quando você trabalha e descansa (art. 7, I, e art. 11, I, por poder ser lida como informação de saúde). Ninguém pode ligá-la por você. Você a revoga desligando-a, e pode apagar os ajustes e as respostas ali mesmo.',
            'O Monitor de choro: seu consentimento específico, pedido em cada aparelho antes de ligar, a um membro que pode registrar para o bebê (art. 11, I, e art. 14, § 1º). Você o revoga na página do monitor; os períodos já registrados continuam como registros comuns até você apagá-los.',
            'A precisão das estimativas: calculada a partir dos seus registros para oferecer as estimativas que você vê (art. 7º, V) e, quando uma estimativa é sobre um registro de saúde, como a dose de um remédio, com base no seu consentimento para as informações de saúde (art. 11, I).',
            'Registros técnicos e proteção do serviço: nosso legítimo interesse em mantê-lo funcionando e seguro (art. 7º, IX), limitado ao necessário e sem usar informações de saúde.',
            'Quando a lei ou uma autoridade exigir que guardemos ou entreguemos dados: cumprimento de obrigação legal (art. 7º, II, e art. 11, II, a).',
          ],
        },
        {
          kind: 'p',
          text: 'Dados de crianças são sempre tratados no melhor interesse da criança (art. 14); veja [Crianças](#privacy-children).',
        },
      ],
    },
    {
      id: 'consent',
      title: 'Seu consentimento e os termos de uso',
      blocks: [
        {
          kind: 'p',
          text: 'Antes de você usar o Lotties, pedimos que aceite os [Termos de Uso](/terms) e esta política, uma vez para cada versão, e que declare ser pai, mãe ou responsável legal da criança, ou um adulto autorizado por eles (familiar, cuidador ou profissional de saúde). É o seu consentimento específico e em destaque para tratar os dados de saúde de uma criança para o serviço funcionar (LGPD art. 11, I, e art. 14, §1). Cada pessoa consente por si mesma: quem é dono da família, um pai ou cuidador convidado e um médico.',
        },
        {
          kind: 'list',
          items: [
            'O que registramos: seu identificador de usuário, a versão, a data e a hora, o idioma do texto e a condição que você declarou. Não registramos seu endereço IP. Os registros são apagados junto com a sua conta.',
            'Enquanto você não aceitar, o servidor recusa qualquer pedido de dados de um bebê, e os lembretes, a skill da Alexa e os assistentes de IA não funcionam para você. Você sempre pode abrir os ajustes da conta, baixar seus dados e apagar sua conta.',
            'Os recursos opcionais (lembretes, a skill da Alexa, assistentes de IA) têm consentimento próprio, desligado por padrão, registrado quando você liga ou desliga, com uma frase ao lado do botão dizendo o que sai do nosso controle.',
            'Uma mudança relevante (novos dados coletados, um novo destinatário ou finalidade, uma mudança nos seus direitos ou em quem é o responsável) pede seu consentimento de novo antes de você continuar. Uma mudança pequena mostra um aviso com um link para esta página.',
            'Você pode retirar o consentimento a qualquer momento. Como o Lotties não funciona sem ele, retirar significa baixar seus dados e apagar sua conta em Ajustes > Privacidade e dados. Se você recusar no início, sai do app e nada sobre uma criança é guardado.',
            'O Lotties está em fase de teste: pode ter falhas, ficar fora do ar e perder dados, e nenhum sistema é totalmente seguro, então não dá para descartar um vazamento. Adotamos as medidas de segurança descritas abaixo e, se algo relevante acontecer, avisamos você e a ANPD, como a lei exige.',
          ],
        },
      ],
    },
    {
      id: 'sharing',
      title: 'Quem vê seus dados e com quem compartilhamos',
      blocks: [],
      subsections: [
        {
          id: 'people',
          title: 'Pessoas com quem você compartilha um bebê',
          blocks: [
            {
              kind: 'p',
              text: 'Os registros de um bebê são vistos apenas pelas pessoas que o titular do bebê convidar, com o papel que receberem:',
            },
            {
              kind: 'list',
              items: [
                'Titular e Responsável: veem tudo, registram e alteram os registros. Só o Titular gerencia membros, convites e o acesso de médicos.',
                'Cuidador(a): vê os registros do bebê e registra; altera só o que ele mesmo registrou.',
                'Visualizador: só visualiza.',
                'Médico(a): vê só as seções que o titular compartilhar (diário, crescimento, medicamentos, vacinas, fórmulas, notas), nunca as consultas, os membros nem os médicos e clínicas que você salvou. O titular pode ver no registro de acessos quando cada médico abriu os dados do bebê, e pode mudar ou encerrar esse acesso a qualquer momento.',
              ],
            },
            {
              kind: 'p',
              text: 'Notas marcadas como privadas só são vistas por quem as escreveu. Os médicos no Lotties se autodeclaram; não verificamos o registro profissional.',
            },
          ],
        },
        {
          id: 'companies',
          title: 'Empresas e serviços que recebem dados',
          blocks: [
            {
              kind: 'p',
              text: 'Não vendemos dados pessoais nem os entregamos a anunciantes, corretores de dados ou empresas de análise. Os dados só chegam a outras empresas nestes casos:',
            },
            {
              kind: 'table',
              id: 'recipients',
              caption: 'Quem recebe dados do Lotties, e quando',
              columns: ['Quem', 'O que recebe', 'Quando'],
              rows: [
                {
                  id: 'cloudflare',
                  cells: [
                    'Cloudflare (DNS e proxy reverso)',
                    'Todo o tráfego para lotties.app e auth.lotties.app passa pela rede da Cloudflare antes de chegar aos nossos servidores. A Cloudflare vê o seu endereço de rede, as páginas e rotas de API que você acessa e o conteúdo criptografado dessas requisições. Ela não recebe as credenciais da sua conta nem os registros do bebê em uma forma que possa ler além do que o HTTPS permite a um proxy ver.',
                    'Sempre, sempre que você usa o lotties.app.',
                  ],
                },
                {
                  id: 'pushServices',
                  cells: [
                    'Serviços de push dos navegadores: Google (Chrome e a maioria dos navegadores Android), Mozilla (Firefox), Apple (Safari) e Microsoft (Edge)',
                    'O endereço de push do seu aparelho e o horário e o tamanho de cada lembrete ou alerta (como o "Choro detectado" do Monitor de choro). O conteúdo vai criptografado, de modo que só o seu aparelho consegue lê-lo; é o seu aparelho que monta o texto que você vê. Nenhum som é enviado.',
                    'Só se você ativar as notificações em um aparelho.',
                  ],
                },
                {
                  id: 'appPushServices',
                  cells: [
                    'Serviços de push dos apps: Apple Push Notification service (app de iOS) e Google Firebase Cloud Messaging (app de Android)',
                    'O token de push do app no seu aparelho e, quando algo muda nos registros de um bebê que você acompanha, uma mensagem sem conteúdo: nenhum nome, nenhum registro, nenhum horário de registro, nada sobre o bebê. Pelas mensagens, a Apple e o Google só ficam sabendo que este app foi avisado para se atualizar, e quando. No app de Android, para criar o token, a biblioteca do Firebase dentro do app também envia ao Google, segundo a documentação do Firebase, um identificador de instalação do Firebase, o pacote do app e o identificador do app no Firebase, e as versões do app, do Android e da biblioteca. O app de iOS não acrescenta nenhuma biblioteca para isso: ele pede o token ao próprio iOS.',
                    'Só no app de iOS ou de Android, enquanto houver um widget do Lotties na tela inicial (ou, no app de iOS, na tela de bloqueio).',
                  ],
                },
                {
                  id: 'alexa',
                  cells: [
                    'Amazon (Alexa)',
                    'A Amazon grava e processa o que você fala com a Alexa, segundo os termos de privacidade da própria Amazon. O Lotties recebe só o comando e seus valores e devolve uma resposta curta que a Alexa fala. A resposta não inclui o nome do bebê, a menos que você ative “Falar o nome do bebê nas respostas” em Configurações, Assistentes de voz, e não inclui o nome de um medicamento, a menos que você ative ali “Falar o nome dos remédios nas respostas”. Ela nunca inclui textos digitados por você ou por outras pessoas (anotações, títulos de consultas, nomes de fórmulas) nem dados de médicos ou de clínicas (nome, endereço, telefone, e-mail, registro): do médico, pode dizer só a especialidade do próximo compromisso, como “com pediatra”, quando o que você digitou corresponde a uma especialidade conhecida. Ela nunca inclui a quantidade, a dose, os horários ou o intervalo de um medicamento. Pode incluir horários de mamadas e de sono, a quantidade de fraldas, a data e a hora do próximo compromisso (e, num tipo predefinido como vacinação, esse tipo), as vacinas pendentes, o que você acabou de registrar (como um banho, uma temperatura, um sintoma ou que uma dose de medicamento foi dada, do jeito que você disse, sem julgamento e sem orientação), o número de lembretes de medicamentos cadastrados por você que estão pendentes e o horário do próximo (com o aviso de que são lembretes seus e não recomendações do Lotties), e estimativas e resumos calculados a partir do seu registro: a próxima soneca, mamada ou troca de fralda esperada, a média de fraldas por dia, as quantidades das últimas mamadeiras, o sono de hoje até agora e, se você perguntar por que o bebê está chorando, as causas mais prováveis do dia a dia com os fatos registrados por trás delas. Os registros feitos por voz ficam marcados no app como feitos pela Alexa; a marca guarda só a palavra “alexa” e, num pedido de exclusão, o horário. A Amazon também guarda o token de acesso que liga a skill à sua conta.',
                    'Só se você ativar a skill do Lotties e vincular sua conta. Para parar, desvincule no app Alexa.',
                  ],
                },
                {
                  id: 'addressLookup',
                  cells: [
                    'Busca de endereço: BrasilAPI, ViaCEP e o Nominatim do OpenStreetMap',
                    'Só o CEP ou o texto que você digitou, enviados pelo nosso servidor. Nem o seu endereço de rede, nem a sua conta, nem o bebê, nem mais nada.',
                    'Só quando você toca em Buscar endereço ao cadastrar um médico ou uma clínica.',
                  ],
                },
                {
                  id: 'userLinks',
                  cells: [
                    'Apps e sites que você abre a partir do Lotties: Google Maps, WhatsApp e os apps de telefone, e-mail e calendário',
                    'O que você escolhe enviar: o endereço que você abre no mapa, o número para o qual liga ou manda mensagem, uma consulta que você adiciona ao calendário, um link de convite ou um arquivo que você compartilha.',
                    'Só quando você toca nesse tipo de link ou compartilha algo. Valem os termos deles.',
                  ],
                },
                {
                  id: 'appStores',
                  cells: [
                    'Apple App Store e Google Play',
                    'Cuidam do download do app. Dependendo das configurações do seu aparelho, podem nos passar estatísticas agregadas e relatórios de falhas; nunca os seus registros.',
                    'Só se você instalar o app para iOS ou Android.',
                  ],
                },
                {
                  id: 'github',
                  cells: [
                    'GitHub',
                    'Nada é enviado automaticamente. Se você tocar em Relatar um problema, o formulário de issue do GitHub abre com quatro dados técnicos já preenchidos: a versão do app, a sua plataforma (web, iOS ou Android), o idioma do app e a tela em que você estava, sem nenhum identificador. Nunca o seu nome, a sua conta, o bebê ou os registros. O GitHub recebe esses quatro dados quando o formulário abre; nada é publicado a menos que você decida enviar. Se você visitar nosso código-fonte ou nos escrever por lá, valem os termos do GitHub, e as issues são públicas.',
                    'Só se você visitar, escrever ou tocar em Relatar um problema.',
                  ],
                },
              ],
            },
            {
              kind: 'p',
              text: 'Também podemos revelar dados quando a lei ou uma ordem judicial exigir.',
            },
          ],
        },
      ],
    },
    {
      id: 'children',
      title: 'Crianças',
      blocks: [
        {
          kind: 'p',
          text: 'O Lotties é feito para adultos: pais, outros cuidadores e profissionais de saúde. Ele não é feito para ser usado por crianças.',
        },
        {
          kind: 'p',
          text: 'O app guarda informações sobre bebês, registradas pelos pais ou responsáveis legais e pelas pessoas que eles convidam. Pela LGPD (art. 14), tratamos esses dados no melhor interesse da criança e apenas para fazer o app funcionar para a família: nunca para publicidade e nunca para tomar decisões sobre a criança ou a família.',
        },
        {
          kind: 'p',
          text: 'Cadastre um bebê só se você for o pai, a mãe ou o responsável legal, ou tiver a permissão deles. Um pai, mãe ou responsável legal pode nos pedir para ver, corrigir ou apagar os dados da criança (veja [Seus direitos](#privacy-rights)).',
        },
        {
          kind: 'p',
          text: 'O Monitor de choro só escuta o quarto do bebê em um aparelho onde um familiar que pode registrar para o bebê o ligou e concordou com os termos. O som é analisado nesse aparelho e nunca é guardado; só os períodos de choro são registrados.',
        },
      ],
    },
    {
      id: 'rights',
      title: 'Seus direitos e como exercê-los',
      blocks: [
        {
          kind: 'p',
          text: 'Pela LGPD (art. 18), você pode nos pedir: a confirmação de que tratamos seus dados e o acesso a eles; a correção de dados incompletos, errados ou desatualizados; a anonimização, o bloqueio ou a eliminação de dados desnecessários, excessivos ou tratados em desacordo com a lei; a portabilidade dos seus dados para outro serviço; a eliminação dos dados tratados com o seu consentimento; a informação sobre com quem os compartilhamos; a informação de que você pode não dar o consentimento e o que acontece nesse caso; e a revogação do consentimento. Você também pode reclamar à autoridade de proteção de dados, a [ANPD](https://www.gov.br/anpd/pt-br).',
        },
      ],
      subsections: [
        {
          id: 'in-app',
          title: 'No app',
          blocks: [
            {
              kind: 'list',
              items: [
                'Ver e corrigir: o que você registra aparece no app, e você pode editar conforme o seu papel permite. Seu perfil de profissional de saúde fica em Ajustes.',
                'Baixar uma cópia: [Central > Exportar dados](/hub/export) baixa um arquivo completo e legível de um bebê (Titulares e Responsáveis), que outro servidor Lotties pode importar. Em [Ajustes > Conta e dados](/settings#account), Baixar meus dados salva o que este aparelho tem. Um profissional de saúde encontra a opção na área do médico, [Ajustes > Conta e dados](/doctor/settings#account): seu perfil profissional e as notas, sugestões e medidas que registrou.',
                'Apagar registros: um registro apagado some na hora em todos os aparelhos. O servidor o mantém oculto, para que todos os aparelhos fiquem sabendo da exclusão, até o bebê ou a sua conta serem excluídos; se você precisar que ele seja eliminado antes, fale com a gente.',
                'Parar de compartilhar: o titular remove membros e médicos em [Central > Membros e papéis](/hub/family), onde qualquer pessoa também pode sair de um bebê.',
                'Revogar o consentimento de recursos opcionais: desative as notificações em [Ajustes](/settings#notifications), desvincule a skill no app Alexa, mude ou encerre o acesso de um médico em [Central > Acesso do médico](/hub/family#doctor-access) desligue a estimativa de descanso ou apague os dados dela na aba Descanso de [Insights](/insights), e retire o consentimento do Monitor de choro na página dele, [Central > Monitor de choro](/hub/cry-monitor), em cada aparelho. A atualização dos widgets para em um aparelho quando você sai da conta nele, ou quando tira o último widget do Lotties dele e abre o app (ele confere toda vez que abre).',
                'Excluir sua conta: [Ajustes > Conta e dados](/settings#account) > Excluir minha conta (na área do médico, [Ajustes > Conta e dados](/doctor/settings#account)). Bebês que só você usa são apagados com todos os registros. Em um bebê que outras pessoas mantêm, seu acesso termina; suas notas privadas, lembretes e perfil de médico são apagados; e o que você adicionou continua para elas sob o nome "Former member" (ex-membro). Se você for o único titular de um bebê que outras pessoas usam, torne outra pessoa titular antes.',
                'Sua conta de acesso no nosso servidor de login é excluída junto com seus dados quando o nosso servidor está configurado para isso, e o app diz antes da confirmação se ela será. Quando não está configurado, ou o servidor de login não responde naquele momento, seus dados são apagados mesmo assim, o app avisa que a conta de acesso continua (ela não guarda dados de bebês), e você pode nos pedir a remoção.',
              ],
            },
          ],
        },
        {
          id: 'ask-us',
          title: 'Falando com a gente',
          blocks: [
            {
              kind: 'p',
              text: 'Para qualquer outro pedido, ou se você não conseguir entrar: {contact}. Podemos pedir que você confirme que é você, por exemplo escrevendo do e-mail da sua conta. Respondemos assim que possível e enviamos a declaração completa dos seus dados em até 15 dias, como determina a LGPD (art. 19).',
            },
          ],
        },
      ],
    },
    {
      id: 'retention',
      title: 'Por quanto tempo guardamos',
      blocks: [
        {
          kind: 'list',
          items: [
            'Seus registros: até você apagá-los, o bebê ser excluído ou você excluir sua conta.',
            'Registros apagados: ficam ocultos até o bebê ou a sua conta serem excluídos (veja [Seus direitos](#privacy-rights)).',
            'Precisão das estimativas: cada um desses dados é apagado quando o horário a partir do qual a estimativa contou fica mais de 180 dias no passado, mas só na próxima vez que nosso servidor guardar um novo dado de precisão para esse bebê (o que acontece quando alguém abre as estimativas do bebê, normalmente depois de um novo registro). Não há limpeza automática nesse intervalo: se nenhum dado novo for guardado para o bebê, eles ficam até o bebê ser excluído. Apagar um registro do dia a dia não apaga esses dados.',
            'O que você adicionou a um bebê que outras pessoas mantêm: continua com esse bebê depois que você sai ou exclui sua conta, sem o seu nome.',
            'Sua conta de login: até você excluir sua conta.',
            'Sua escolha de unidades de medida: até você mudá-la ou excluir sua conta.',
            'Os ajustes da estimativa de descanso e os horários de "já acordei" que você respondeu: até você mudá-los, desligar a estimativa e apagá-los ali, ou excluir sua conta. A estimativa em si nunca é guardada.',
            'Lembretes: o registro de envio por 14 dias; adiamentos e dispensas por 7 dias após a última mudança. Um aparelho que fica 90 dias sem abrir o app para de receber lembretes, e o endereço de push de um aparelho desativado é apagado 30 dias depois.',
            'Atualização dos widgets: o token de push de um aparelho é desativado quando você sai da conta nele, quando o app percebe que o último widget do Lotties foi tirado (ele confere toda vez que abre), quando a Apple ou o Google avisam que ele não funciona mais ou os envios para ele falham seguidamente, ou quando o app não o renova há 60 dias; tokens desativados são apagados 30 dias depois.',
            'Registro de acessos de médicos e convites: ficam com o bebê até ele ser excluído.',
            'Monitor de choro: o som nunca é guardado. Os períodos de choro que ele registra são registros comuns (acima); o consentimento fica no aparelho até você retirá-lo ou sair da conta.',
            'Modo mãos livres: o som nunca é guardado. O texto reconhecido fica na tela até você sair dela, e só sai do celular em um arquivo de resultados do teste guiado que você exporta. Os registros que ele faz são guardados como qualquer outro registro. A escolha de ligá-lo fica guardada no aparelho até você desligar ou sair da conta. Ouvir “lótis”: nada do que é ouvido é guardado; os modelos de fala e o registro de como terminou a última escuta ficam no celular até você desligar ou sair da conta. No iPhone, a cópia dos registros recentes e os comandos entendidos que esperam para ser anotados ficam no celular até serem anotados, você desligar ou sair da conta, e a lista “Comandos de voz não anotados” até você remover uma linha, desligar ou sair da conta. Os contadores do modo só ouvir (sem som, sem palavras) ficam no celular até você zerá-los, desligar ou sair da conta; os resultados do teste guiado ficam só na memória do app. Suas respostas sobre registros de voz (Certo, Errado) ficam no celular até você sair da conta, trocar de conta ou tocar em “Limpar resultados”, e não quando você desliga o mãos livres (você ainda pode compartilhá-las ou limpá-las depois); apagar a sua conta as remove com os demais dados do app nesse celular.',
            'Registros técnicos (logs): só pelo tempo necessário para operar e proteger o serviço.',
            'Cópias do banco feitas antes de atualizações: apagadas quando não forem mais necessárias. Até lá, ainda contêm dados apagados nesse meio-tempo.',
            'No seu aparelho: até você sair da conta (o app então apaga a cópia) ou limpar os dados do app.',
            'Arquivos que você exporta: onde você os guardar. Não conseguimos apagá-los por você.',
          ],
        },
      ],
    },
    {
      id: 'security',
      title: 'Como protegemos seus dados',
      blocks: [
        {
          kind: 'list',
          items: [
            'Toda conexão com lotties.app é criptografada (HTTPS); acessos por HTTP simples são redirecionados.',
            'O login acontece no nosso próprio servidor de login (Keycloak); o app nunca vê sua senha. O acesso usa tokens que expiram, que o servidor confere a cada pedido.',
            'A cada pedido, o servidor confere o seu papel naquele bebê e, para um médico, as seções compartilhadas. Notas privadas são filtradas no próprio banco de dados para todos, menos para quem as escreveu.',
            'Links de convite e os códigos dos lembretes são guardados apenas como resumos criptográficos irreversíveis (hashes).',
            'O app roda só o próprio código: sem scripts, fontes ou rastreadores de terceiros, o que é garantido por uma Política de Segurança de Conteúdo (CSP) rígida. O modelo de sons do Monitor de choro também vem do nosso próprio servidor.',
            'No app web, só as páginas do próprio Lotties podem usar o microfone (uma Política de Permissões), e só depois que você liga o Monitor de choro; o navegador mostra quando ele está em uso. Nos apps de iOS e Android, o microfone só é usado com a permissão do próprio celular, que você pode tirar quando quiser nos ajustes do celular.',
            'Limites de quantidade e de tamanho de pedidos; a conexão com a Alexa confere a assinatura da Amazon em cada pedido.',
            'O servidor usa uma conta de banco de dados com permissões limitadas e mantém senhas e chaves fora do código-fonte. Os logs do próprio app deixam de fora o que você escreve.',
            'O acesso de administrador aos servidores é restrito ao mantenedor. Só olhamos os dados guardados quando é preciso para operar o serviço, resolver um problema que você relatou ou cumprir a lei.',
          ],
        },
        {
          kind: 'p',
          text: 'Nenhum sistema é totalmente seguro. Os dados no seu aparelho e os arquivos que você exporta não são criptografados pelo app: proteja seu aparelho, saia da conta em aparelhos compartilhados e guarde bem os arquivos exportados. Se um incidente de segurança puder trazer risco ou dano relevante a você, avisaremos você e a ANPD (LGPD, art. 48).',
        },
        {
          kind: 'p',
          text: 'O Lotties roda em servidores de um home lab, não em um data center comercial. O servidor é protegido por um nobreak contra quedas de energia e possui backups automáticos criptografados fora do local, mas não podemos garantir que nenhum dado será perdido. Para os registros mais importantes, mantenha sua própria cópia usando [Central > Exportar dados](/hub/export).',
        },
      ],
    },
    {
      id: 'transfers',
      title: 'Transferência internacional de dados',
      blocks: [
        {
          kind: 'p',
          text: 'Nossos servidores são operados pelo mantenedor em um home lab (veja [Quem é o responsável](#privacy-controller)). Dados pessoais vão para outros países apenas por meio de recursos opcionais que você escolhe:',
        },
        {
          kind: 'list',
          items: [
            'Cloudflare: DNS e proxy reverso para lotties.app e auth.lotties.app. Todo o tráfego passa pela rede da Cloudflare, que opera no mundo todo, inclusive nos Estados Unidos. A Cloudflare vê o seu endereço de rede e as rotas que você acessa; o conteúdo é criptografado entre o seu navegador e os nossos servidores.',
            'Notificações: os serviços de push do Google, da Mozilla, da Apple e da Microsoft, que funcionam no mundo todo, inclusive nos Estados Unidos. Eles não conseguem ler o conteúdo dos lembretes nem dos alertas.',
            'Atualização dos widgets nos apps de iOS e Android: a Apple, que opera o Apple Push Notification service, e o Google, que opera o Firebase Cloud Messaging, ambos no mundo todo, inclusive nos Estados Unidos. As mensagens não levam conteúdo.',
            'Alexa: a Amazon, que processa os pedidos de voz nos próprios data centers, inclusive nos Estados Unidos.',
            'Busca de endereço: o Nominatim do OpenStreetMap é mantido pela OpenStreetMap Foundation, sediada no Reino Unido. A BrasilAPI e o ViaCEP também podem usar servidores fora do Brasil.',
            'As lojas de apps da Apple e do Google e o GitHub, quando você os usa, segundo os termos deles.',
          ],
        },
        {
          kind: 'p',
          text: 'Essas transferências acontecem só para fazer o que você pediu, quando você ativa o recurso (LGPD, art. 33, IX). Se não quiser, não ative esses recursos; o resto do app funciona sem eles.',
        },
      ],
    },
    {
      id: 'device-storage',
      title: 'Cookies e armazenamento no seu aparelho',
      blocks: [
        {
          kind: 'p',
          text: 'O Lotties não usa cookies de publicidade nem de rastreamento, e o app em si não cria cookies. Para funcionar, inclusive offline, ele guarda no seu aparelho:',
        },
        {
          kind: 'list',
          items: [
            'Sua sessão de login (tokens do nosso servidor de login, com seu nome e e-mail), no armazenamento local do navegador. O servidor de login cria os próprios cookies de sessão, no endereço dele, para manter você conectado.',
            'Uma cópia dos registros dos seus bebês e das alterações ainda não enviadas, no banco de dados do navegador (um por conta).',
            'Preferências e atalhos: idioma, tema, o bebê selecionado, botões fixados, cartões dispensados, valores e estimativas recentes e quantas vezes você abre cada item da Central (para ordenar seus atalhos).',
            'Um link de convite que você abriu, até terminar de entrar ou de criar a conta, por no máximo um dia (armazenamento local); ele é apagado depois de usado e quando você sai.',
            'Se você usar o Monitor de choro: que você concordou neste aparelho (quando, e com qual versão do texto) e a sensibilidade escolhida. Nunca nenhum som.',
            'Se você ligar o modo mãos livres em um app de celular: que ele está ligado, e qual registro ele fez por último, ou que a última ação dele foi parar, pausar ou retomar, e quando (para o Desfazer funcionar mesmo depois que o app foi fechado), até você desligar ou sair da conta. Nunca nenhum som nem texto reconhecido.',
            'Se você ligar a escuta de “lótis” em um app de Android que a tenha: suas escolhas para ela (idioma, limite de tempo, só sinais sonoros à noite, só ouvir), os modelos de fala que ela baixou, o horário e o motivo de como terminou a última escuta e os contadores do seu teste só ouvir (horários, contagens, códigos, leituras de bateria e de processador), até você desligar ou sair da conta (os contadores também até você zerá-los). Nunca nenhum som nem texto reconhecido.',
            'Se você ligar a escuta de “lótis” em um app de iPhone que a tenha: suas escolhas para ela (idioma, limite de tempo, só sinais sonoros à noite, “Perguntar antes de anotar”), o horário e o motivo de como terminou a última escuta, uma cópia do que os comandos precisam dos registros recentes do bebê selecionado, os comandos entendidos (tipo, valores e horário, nunca as palavras) que esperam até o Lotties estar aberto e a lista “Comandos de voz não anotados”, até você desligar ou sair da conta (depois de uma sessão expirada, até você entrar de novo). Nunca nenhum som nem texto reconhecido.',
            'Em um app de celular com o Mãos livres: a lista de frases de voz extras que o Lotties publica para todos (sem dados pessoais), até uma lista mais nova a substituir ou você sair da conta.',
            'Se você responder se um registro de voz foi anotado certo, ou tocar em “Falei e nada aconteceu”, em um app de celular: uma lista de no máximo 500 linhas (tipo de registro, se veio da escuta de “lótis” ou do toque e fala, se um “sim” foi pedido, a sua resposta e quando, plataforma e idioma; para “nada aconteceu”, também o horário), até você sair da conta, trocar de conta ou tocar em “Limpar resultados”. Nunca som, texto reconhecido, a quantidade ou o horário que um registro anotou, observação ou bebê.',
            'Os arquivos do próprio app, para que ele abra offline. Nenhum registro fica nesse cache.',
          ],
        },
        {
          kind: 'p',
          text: 'Sair da conta apaga do aparelho os registros e as preferências dessa conta; antes, o app avisa se há alterações ainda não enviadas. Idioma, tema e a sensibilidade do Monitor de choro continuam. Os apps para iOS e Android guardam os mesmos dados no armazenamento do próprio app; desinstalar remove tudo.',
        },
      ],
    },
    {
      id: 'not-medical',
      title: 'O Lotties não é um dispositivo médico',
      blocks: [
        {
          kind: 'p',
          text: 'O Lotties é uma ferramenta de registro e lembretes para famílias. Ele não é um dispositivo médico e não diagnostica, não trata nem dá orientação médica. Estimativas, padrões e faixas típicas são informação, não recomendação.',
        },
        {
          kind: 'p',
          text: 'Doses e horários de remédios vêm só do que você ou um médico cadastrou; siga sempre a orientação do seu médico. Lembretes podem atrasar ou falhar (sem conexão, configurações do celular), então não dependa só deles. Em uma emergência, procure um médico ou o serviço de emergência.',
        },
        {
          kind: 'p',
          text: 'O Monitor de choro não é uma babá eletrônica nem um dispositivo de segurança. Ele pode não perceber um choro e pode reagir a outros sons; só funciona enquanto a página dele está aberta e a tela ligada. Mantenha sempre um jeito de ouvir o seu bebê você mesmo.',
        },
      ],
    },
    {
      // Um recurso planejado, não construído (dataFlows.ts PLANNED_FLOWS, docs/design/34-community-insights.md):
      // mantenha o texto "ainda não está ativo" até o recurso existir; os testes conferem.
      id: 'community-insights',
      title: 'Comparações com outros bebês (opcional, ainda não ativo)',
      blocks: [
        {
          kind: 'note',
          text: 'Ainda não está ativo. Este recurso não existe hoje no Lotties: está desligado para todos, e nada sobre o seu bebê é usado para ele ou compartilhado com alguém. Esta seção explica como ele funcionaria, para que você saiba antes de ele existir. Ele só começaria para um bebê depois que o Titular ou um Responsável desse bebê o ativasse.',
        },
        {
          kind: 'p',
          text: 'As comparações com outros bebês juntariam informações de muitos bebês cujas famílias escolheram participar, para dar a todas as famílias estimativas melhores para a idade do bebê do que as tabelas gerais publicadas conseguem. Seriam opcionais: o app funciona do mesmo jeito sem elas.',
        },
      ],
      subsections: [
        {
          id: 'purposes',
          title: 'Para que serviriam',
          blocks: [
            { kind: 'p', text: 'Estatísticas de grupo, por idade em semanas, para:' },
            {
              kind: 'list',
              items: [
                'Quanto leite oferecer: as quantidades típicas por mamadeira de bebês da mesma idade, para sugerir quantidades iniciais melhores.',
                'Crescimento: como o peso, o comprimento e o perímetro cefálico do seu bebê se comparam com os de bebês da mesma idade, ao lado das curvas oficiais de crescimento.',
                'Tempo de bruços: quanto tempo de bruços por dia bebês da mesma idade costumam ter.',
                'Rotinas de sono e de alimentação: sonecas, sono noturno, mamadas e fraldas típicos nessa idade, como contexto para os padrões do próprio bebê.',
                'Padrões fora do comum: perceber quando a rotina do bebê muda muito em relação ao que é habitual para ele, comparando com o quanto as rotinas de bebês dessa idade costumam variar. Nunca chamariam um bebê ou um valor de normal ou anormal.',
                'Choro: o que as famílias de bebês da mesma idade mais acharam que ajudou, para ordenar as sugestões de "Por que ela está chorando?".',
                'Outras estimativas do mesmo tipo, cada uma incluída na lista publicada (veja as proteções abaixo) antes de ser usada.',
              ],
            },
            {
              kind: 'p',
              text: 'Como tudo no Lotties, seriam informação, não orientação médica (veja [O Lotties não é um dispositivo médico](#privacy-not-medical)).',
            },
          ],
        },
        {
          id: 'consent',
          title: 'Só se você disser sim',
          blocks: [
            {
              kind: 'list',
              items: [
                'Ficariam desligadas para todos os bebês até que alguém as ativasse, em uma tela própria que explica o recurso em palavras simples. Nunca fariam parte da criação da conta, do aceite desta política nem de nenhuma outra etapa, e o app funcionaria do mesmo jeito se você dissesse não.',
                'A escolha seria feita para cada bebê, pelo Titular ou por um Responsável do bebê que confirme ser o pai, a mãe ou o responsável legal da criança. Cuidadores, Visualizadores e médicos não poderiam ativá-las. Todos os Titulares e Responsáveis do bebê veriam se elas estão ativas, e qualquer um deles poderia desativá-las.',
                'Guardaríamos um registro da escolha: quem disse sim, para qual bebê, quando e para qual versão do texto, para poder demonstrar que o consentimento foi dado.',
                'Base legal: o consentimento específico do pai, da mãe ou do responsável legal para essa finalidade, separado de qualquer outro (LGPD, art. 11, I, e art. 14, § 1º), sempre no melhor interesse da criança.',
              ],
            },
          ],
        },
        {
          id: 'data',
          title: 'O que usariam, e o que nunca usariam',
          blocks: [
            {
              kind: 'table',
              id: 'planned',
              caption: 'Planejado, não coletado hoje: o que cada estimativa usaria',
              columns: ['Estimativa', 'O que usaria', 'O que você veria'],
              rows: [
                {
                  id: 'milk',
                  cells: [
                    'Quanto leite oferecer',
                    'Idade em semanas; a quantidade tomada em cada mamadeira e se era fórmula ou leite materno (nunca qual fórmula); mamadeiras por dia.',
                    'Quantidades típicas por mamada para a idade, como atalhos iniciais da quantidade da mamadeira.',
                  ],
                },
                {
                  id: 'growth',
                  cells: [
                    'Crescimento',
                    'Idade em semanas em cada medição; peso, comprimento e perímetro cefálico.',
                    'Onde as medidas do seu bebê ficam entre as de bebês da mesma idade, ao lado das curvas oficiais.',
                  ],
                },
                {
                  id: 'tummyTime',
                  cells: [
                    'Tempo de bruços',
                    'Idade em semanas; minutos de bruços por dia.',
                    'Quanto tempo de bruços bebês dessa idade costumam ter.',
                  ],
                },
                {
                  id: 'routine',
                  cells: [
                    'Rotinas de sono e de alimentação',
                    'Idade em semanas; por dia, a quantidade e a duração das sonecas e do sono noturno, e a quantidade de mamadas e de fraldas.',
                    'Rotinas típicas nessa idade.',
                  ],
                },
                {
                  id: 'patterns',
                  cells: [
                    'Padrões fora do comum',
                    'As mesmas contagens e durações diárias, comparadas com as semanas anteriores do próprio bebê.',
                    'Um aviso discreto quando a rotina muda muito em relação ao habitual dele; nunca um rótulo.',
                  ],
                },
                {
                  id: 'crying',
                  cells: [
                    'Choro',
                    'Idade em semanas; quanto durou cada choro e em que parte do dia (manhã, tarde, noite ou madrugada); o que o app sugeriu primeiro e o que você disse que ajudou.',
                    'O que mais ajudou bebês dessa idade.',
                  ],
                },
              ],
            },
            {
              kind: 'p',
              text: 'Nunca usariam nomes (do bebê, o seu ou de qualquer outra pessoa), a data de nascimento (só a idade em semanas), datas e horários exatos (só a parte do dia), anotações ou qualquer outro texto que você escreve, fotos (o Lotties não coleta nenhuma), localizações ou endereços, os médicos e clínicas que você salvou, remédios, vacinas, sintomas ou temperaturas, nem nada sobre um bebê cuja família não as ativou.',
            },
          ],
        },
        {
          id: 'safeguards',
          title: 'As proteções que teriam',
          blocks: [
            {
              kind: 'list',
              items: [
                'Só números de grupo: medianas e faixas para cada faixa de idade. Nenhum registro individual sairá da conta da sua família, e nenhuma cópia dos seus registros será feita para isso.',
                'Um tamanho mínimo de grupo: uma estatística só será publicada quando vier de pelo menos 20 bebês de famílias diferentes. Grupos menores ficam de fora, e para eles o app continua usando as tabelas publicadas.',
                'Um limite para o peso de cada família: uma família que registra muito não contará mais do que qualquer outra, e valores extremos serão limitados, para que nenhum bebê sozinho mude um número.',
                'Estatísticas fixas, não buscas: os resultados serão um conjunto fixo de números, recalculado periodicamente, e não respostas a perguntas que qualquer pessoa possa fazer, para que não possam ser combinados para identificar um bebê. Quando ajudar, um pouco de ruído aleatório será acrescentado (um método chamado privacidade diferencial).',
                'Calculadas nos nossos próprios servidores (veja [Quem é o responsável](#privacy-controller)). Nenhuma outra empresa receberá os dados nem os resultados.',
                'Sem venda, sem publicidade, sem criação de perfis de famílias e sem decisões sobre a sua criança ou a sua família.',
                'Abertas: o código que calcula as estatísticas fará parte do código-fonte aberto, e a lista de estatísticas, com o que cada uma usa, será publicada antes de ser usada.',
              ],
            },
            {
              kind: 'p',
              text: 'Estatísticas de grupo como essas são muito difíceis de ligar a um bebê, mas nenhum método torna isso impossível em todos os casos. Por isso existem essas proteções e os grupos pequenos ficam de fora. Antes de o recurso ser ativado, as proteções serão avaliadas em um relatório de impacto à proteção de dados pessoais (RIPD), previsto na LGPD.',
            },
          ],
        },
        {
          id: 'results',
          title: 'Quem veria os resultados',
          blocks: [
            {
              kind: 'list',
              items: [
                'Quem usa o Lotties, apenas como comparações dentro do app, como "bebês dessa idade costumam..." ao lado dos números do seu bebê. Ninguém veria os registros de outra família, e nenhuma outra família veria os seus.',
                'Os resultados não seriam entregues nem vendidos a ninguém fora do app.',
                'Médicos: o que um médico que você convidou pode ver continua igual (as seções que você compartilha, veja [Pessoas com quem você compartilha um bebê](#privacy-sharing-people)). Um médico não poderia ativar as comparações para o seu bebê.',
              ],
            },
          ],
        },
        {
          id: 'withdraw',
          title: 'Desativar, e os seus direitos',
          blocks: [
            {
              kind: 'list',
              items: [
                'O Titular ou qualquer Responsável do bebê poderia desativá-las a qualquer momento, tão facilmente quanto foram ativadas. A partir daí, os registros do bebê deixam de ser usados: o próximo cálculo já os deixa de fora.',
                'As estatísticas já calculadas são números de grupo sem ligação com nenhum bebê, então a parte do seu bebê não tem como ser separada delas. Elas são substituídas no próximo cálculo, que já não inclui o seu bebê.',
                'Os registros do seu bebê em si nunca seriam compartilhados: continuam na sua conta, onde você ainda pode vê-los, exportá-los e apagá-los.',
                'Apagar um registro, o bebê ou a sua conta também o tira do próximo cálculo.',
                'Você mantém todos os direitos listados em [Seus direitos](#privacy-rights), inclusive perguntar se os dados do seu bebê foram usados e pedir que eles sejam apagados.',
              ],
            },
          ],
        },
        {
          id: 'activation',
          title: 'Antes de serem ativadas',
          blocks: [
            {
              kind: 'p',
              text: 'Antes de as comparações com outros bebês começarem, atualizaremos esta seção com os detalhes finais (inclusive o tamanho mínimo de grupo e a lista de estatísticas), mudaremos a versão e a data desta política (veja [Mudanças nesta política](#privacy-changes)) e avisaremos você no app. Uma mudança nesta política, sozinha, nunca as ativa: elas só começam para um bebê quando o Titular ou um Responsável desse bebê disser sim na tela própria.',
            },
          ],
        },
      ],
    },
    {
      id: 'changes',
      title: 'Mudanças nesta política',
      blocks: [
        {
          kind: 'p',
          text: 'Esta é a versão {version}, atualizada em {lastUpdated}. Quando mudarmos a política, atualizaremos esta página e a data. Para mudanças importantes, avisaremos antes de elas valerem, por exemplo com um aviso no app. Todas as versões anteriores continuam públicas no [histórico do código-fonte]({repoUrl}).',
        },
      ],
    },
    {
      id: 'contact',
      title: 'Contato',
      blocks: [
        { kind: 'p', text: 'Dúvidas, pedidos sobre seus dados e reclamações: {contact}.' },
        { kind: 'p', text: 'Encarregado pelo tratamento de dados pessoais: {dpo}.' },
        {
          kind: 'p',
          text: 'Se você não ficar satisfeito com a nossa resposta, pode reclamar à [ANPD](https://www.gov.br/anpd/pt-br), a Autoridade Nacional de Proteção de Dados.',
        },
      ],
    },
  ],
  fallbacks: {
    controller: 'os mantenedores do projeto Lotties',
    contact:
      'o [rastreador público de issues do projeto no GitHub]({issuesUrl}), para dúvidas (não publique dados pessoais lá), ou, para qualquer assunto pessoal, um [relato privado aos mantenedores no GitHub]({advisoryUrl})',
    dpo: 'o mesmo contato acima',
  },
};
