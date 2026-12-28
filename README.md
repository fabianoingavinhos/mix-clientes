# Mix Clientes

Sistema web para consulta do **mix de compras por cliente**. O administrador carrega a planilha do relatório de mix; vendedores e supervisores fazem login e pesquisam clientes por **código, nome, fantasia ou CNPJ**.

| Perfil | O que vê |
|---|---|
| **Vendedor** | Somente os clientes cuja coluna `COD_VENDEDOR` da planilha é o seu código |
| **Supervisor** | Todos os clientes cuja coluna `COD_SUPERVISOR` é o seu código |
| **Administrador** | Tudo + painel de administração (usuários, senhas, upload da planilha) |

A restrição é feita **no banco de dados** (Row Level Security do Supabase), então um vendedor não consegue ver dados de outro nem alterando o código do site.

## Arquitetura

- **Front-end**: HTML/CSS/JS puro, hospedado no **GitHub Pages** (esta pasta).
- **Banco + login**: **Supabase** (plano gratuito). Tabelas `profiles` (usuários) e `mix` (planilha).
- Planilha lida no navegador (SheetJS) e enviada em lotes para o banco.

```
index.html          → login + consulta do mix
roteiro.html        → roteiro dos promotores (lojas do dia / semana, próxima visita)
admin.html          → administração (usuários, senhas, upload)
config.js           → URL e chave anon do Supabase  ← ÚNICO arquivo a editar
style.css, common.js → estilos e funções compartilhadas
schema.sql          → script que cria tudo no Supabase
schema_roteiro.sql  → tabela e permissões do roteiro (executar depois do schema.sql)
metas.html          → metas do mês por vendedor e por cliente
schema_metas.sql    → tabela "vendas" e funções das metas (executar depois do schema.sql)
schema_integracao.sql → integração automática com o Winthor (executar depois dos demais)
```

## Instalação (uma vez só, ~10 min)

### 1. Criar o projeto no Supabase
1. Acesse <https://supabase.com>, crie uma conta e clique em **New project**.
2. Escolha um nome, uma senha do banco (guarde) e a região **South America (São Paulo)**.
3. Aguarde o projeto ficar pronto (~2 min).

### 2. Criar as tabelas e o usuário admin
1. No menu lateral, abra **SQL Editor** → **New query**.
2. Copie **todo** o conteúdo de [`schema.sql`](schema.sql), cole e clique em **Run**.
3. Isso cria as tabelas, as regras de permissão, as funções e o usuário inicial:
   - login: `admin`  senha: `admin123` — **troque no primeiro acesso** (botão "Senha" no topo).

### 3. Desativar confirmação de e-mail
Os logins usam e-mails internos (`login@mix.app`) que não recebem mensagens.
1. **Authentication → Sign In / Providers → Email**.
2. Desmarque **Confirm email** e salve.

### 4. Ligar o site ao Supabase
1. Em **Project Settings → API**, copie a **Project URL** e a chave **anon public**.
2. Edite `config.js` neste repositório (pode ser direto no GitHub, ícone de lápis):
   ```js
   SUPABASE_URL: "https://xxxxxxxx.supabase.co",
   SUPABASE_ANON_KEY: "eyJhbGciOi...",
   ```
3. Salve (commit). O GitHub Pages republica em ~1 minuto.

> A chave *anon* é pública por design — a segurança vem das políticas RLS criadas pelo `schema.sql`. **Nunca** coloque a chave `service_role` no site.

### 5. Primeiro uso
1. Abra o site (endereço do GitHub Pages), entre com `admin` / `admin123`.
2. **Administração → Planilha do mix** → carregue o arquivo do relatório. Aguarde a barra concluir.
3. **Administração → Equipe na base** → veja os códigos de vendedores e supervisores presentes.
4. **Administração → Usuários** → crie um login para cada vendedor (com o `cód. vendedor`) e supervisor (com o `cód. supervisor`).
5. Passe login e senha para cada um. Eles podem trocar a própria senha pelo botão **Senha**.

## Atualizando a planilha
A planilha é o **Relatório 8235** do sistema, salvo em **.csv**.

Administração → **Planilha do mix** → escolha o novo arquivo → **Substituir base pela planilha**. A base anterior é apagada e substituída.

Formatos aceitos: `.xlsx`, `.xls`, `.csv` (com `;` ou `,`, com ou sem linha de cabeçalho — sem cabeçalho assume a ordem padrão das 30 colunas do relatório). Com cabeçalho, as colunas devem ter os nomes do relatório (`CODCLI`, `CLIENTE`, `FANTASIA`, `CNPJ_CPF`, `CIDADE`, `UF`, `COD_VENDEDOR`, `VENDEDOR`, `COD_SUPERVISOR`, `SUPERVISOR`, `CODPROD`, `DESCRICAO`, …). Colunas faltantes ficam vazias; obrigatórias: `CODCLI`, `CLIENTE`, `COD_VENDEDOR`, `COD_SUPERVISOR`, `CODPROD`, `DESCRICAO`.

> ⚠️ O formato **.xls** antigo só guarda 65.536 linhas — o Excel corta o resto silenciosamente. Exporte como **.xlsx** ou **.csv**.

## Perguntas frequentes

**Esqueci a senha do admin.** No Supabase, SQL Editor:
```sql
select admin_redefinir_senha((select id from profiles where login = 'admin'), 'novaSenha');
```
(execute como o próprio editor do Supabase — ele tem permissão total.)

**Quero mudar o nome que aparece no topo.** Edite `EMPRESA` em `config.js`.

**Um vendedor não vê nenhum cliente.** Confira se o `cód. vendedor` do usuário é igual ao `COD_VENDEDOR` da planilha (aba *Equipe na base*).

**Limites do plano gratuito do Supabase.** 500 MB de banco (a planilha atual usa ~30 MB) e o projeto pausa após 7 dias sem uso — basta reativar no painel.

## Roteiro dos promotores

A aba **Roteiro** mostra as lojas que cada promotor visita no dia (ou na semana), com sequência, endereço, frequência, próxima visita e última compra. A permissão é a mesma do mix: vendedor vê as lojas do seu `COD_RCA`, supervisor as do seu `COD_SUPERVISOR`, admin tudo.

1. Execute `schema_roteiro.sql` no SQL Editor do Supabase (uma vez).
2. **Administração → Planilha do roteiro** → carregue o relatório da **rotina 8236** (promotores x dia de visita), exportado em .csv com cabeçalho (COD_SUPERVISOR, COD_RCA, COD_PROMOTOR, CODCLI, DATA_PROXIMA_VISITA, PERIODICIDADE…). O roteiro atual é substituído.

A planilha traz só a **próxima** visita e a periodicidade (7/14/28 dias); as datas seguintes são calculadas (próxima + n × periodicidade), então dá para consultar qualquer dia futuro.

## Metas do mês (venda do ano passado + crescimento)

A aba **Metas** mostra, para cada vendedor, quanto falta para bater a meta do mês em quatro indicadores — **financeiro (+15%)**, **quantidade (+15%)**, **mix (+20%)** e **clientes atendidos (+15%)** — e a lista dos clientes com a meta de cada um (ano passado → meta → realizado → falta). Na **Consulta mix**, o cliente selecionado ganha um bloco "Meta do mês" com a mensagem ("para bater a meta deste cliente faltam R$ …, … unidades e … produtos no mix" / "você quase atingiu a meta" / "meta batida") e o botão **🎯 Sugerir pedido pela meta**, que preenche a quantidade sugerida com os produtos do mesmo mês do ano passado (+15%, descontando o que já foi comprado no mês) e completa o mix com os produtos mais vendidos nos outros meses. A lista de clientes mostra um selo com o que falta.

Base = venda do **mesmo mês do ano anterior**; se esse mês não estiver na planilha, usa a média mensal dos meses carregados. Percentuais ajustáveis em `config.js` (`METAS: { valor, qtd, mix, clientes }`).

1. Execute `schema_metas.sql` no SQL Editor do Supabase (uma vez).
2. **Administração → Metas (vendas)** tem dois uploads:
   - **Venda do ano passado (set, out, nov e dez)** → **Relatório 8238** em .csv (colunas QTD_LIQ_SET_2025, VLR_LIQ_SET_2025, … por mês).
   - **Venda por cliente do mês atual** → **Relatório 8239** em .csv (MES_REFERENCIA, QTD_LIQUIDA, VALOR_VENDA_LIQUIDA). Recarregue sempre que quiser atualizar o "quanto falta".

## Integração automática com o Winthor (sem planilhas)

Um **agente** instalado num computador da empresa que acessa o Oracle do Winthor roda os SELECTs das rotinas e grava direto nas tabelas do Supabase. São as mesmas tabelas que os uploads de planilha alimentam, então as telas do site não mudam. O agente só faz conexões de saída, por isso não é preciso abrir portas nem usar um túnel.

| Rotina | Base atualizada |
|---|---|
| 8235 | Consulta mix (`mix`) |
| 8236 | Roteiro promotor, Roteiro vendedor e Clientes (`roteiro`, `roteiro_vendedor`, `clientes`) |
| 8238 | Metas: venda do ano passado (`vendas`, origem hist) |
| 8239 | Metas: venda do mês atual (`vendas`, origem atual). Falta cadastrar o SELECT |

1. Execute `schema_integracao.sql` no SQL Editor do Supabase (uma vez).
2. Em **Administração → Usuários**, crie o usuário `integracao` com perfil **Administrador**.
3. No computador do Winthor, abra a pasta **winthor-sync** e rode **INICIAR.bat**. Ele pede o login `integracao` na primeira vez. Depois, instale como serviço com **INSTALAR-SERVICO.bat**.
4. Em **Administração → Integração Winthor**, preencha servidor, porta, service name, usuário e senha do Oracle. Clique em **Testar conexão**, ajuste os supervisores e horários de cada rotina e use **Sincronizar agora**.

A senha do Oracle é criptografada no navegador com a chave pública do agente, e só o agente consegue abri-la. O upload manual de planilhas continua funcionando como alternativa.

## Controle de ponto (TOTVS RH Ponto / Ahgora)

A tela **Controle de ponto** mostra as batidas do dia com data e hora, quem bateu e quem não bateu, indicadores do mês, funcionários por dia, o ponto diário de cada funcionário, hora extra (com alerta de excesso), horas negativas e faltas/atrasos.

| Perfil | O que vê |
|---|---|
| **Administrador** | Todos os funcionários, a aba **Vínculos e alertas** e os botões de atualização |
| **Usuário com a rotina "Controle de ponto"** | Todos os funcionários, endereços, alertas e atualização; não vê o vínculo de usuários. Com perfil **Financeiro** e só essa rotina marcada, o usuário entra no app e enxerga apenas esta tela |
| **Supervisor** | O próprio ponto e o dos vendedores da sua equipe (tela **Meu ponto**) |
| **Demais usuários** | Só o próprio ponto, dia a dia |

A restrição é feita no banco (RLS). Para um usuário enxergar o próprio ponto, o administrador liga o usuário ao cadastro do Ahgora em **Controle de ponto → Vínculos e alertas**.

Os dados vêm do webservice SOAP do Ahgora. A chave SOAP fica guardada como **segredo** da Edge Function no Supabase; ela não aparece no site nem neste repositório.

1. Execute `schema_ponto.sql` no SQL Editor do Supabase (pode ser executado de novo a cada versão).
2. Em **Edge Functions**, crie a função `ponto-sync` com o conteúdo de `supabase/functions/ponto-sync/index.ts` e desligue **Verify JWT with legacy secret** (a função confere o administrador no próprio código).
3. Em **Edge Functions → Secrets**, cadastre `AHGORA_SOAP_KEY` com a chave SOAP do Pontoweb (Configurações → Web Service).

### Atualização automática

O `schema_ponto.sql` agenda três tarefas (pg_cron + pg_net), das 5h às 21h:

| Tarefa | Frequência | O que faz |
|---|---|---|
| `ponto-rapido` | a cada 10 min | funcionários, batidas de hoje e alertas |
| `ponto-completo` | a cada hora | mês inteiro, totais por funcionário e afastamentos |
| `ponto-escala` | a cada 10 min | escala do mês, aos poucos (o Ahgora leva ~2 s por funcionário); não faz nada quando já está em dia |

O botão **Atualizar agora** faz o mesmo que a tarefa rápida; **Atualizar o mês inteiro**, o mesmo que a completa.

### Alerta de quem não bateu o ponto

Depois do horário habitual de entrada mais a tolerância (15 min por padrão, ajustável na tela), quem ainda não bateu gera um aviso na aba **Avisos** para o próprio funcionário, para o supervisor dele e para os administradores (estes recebem um aviso por rodada, com os nomes).

- O Ahgora informa a escala e a jornada de cada dia, mas não o horário. O horário habitual de cada jornada é a mediana da primeira batida dos últimos 45 dias.
- Jornadas em que menos de 60% das pessoas batem ponto são tratadas como folga.
- Quem está afastado (férias, atestado, dispensa de marcação) não gera aviso.
- Sem a lista de afastamentos lida nas últimas 26 horas, nenhum aviso é enviado.
- Só entra no alerta quem bateu ponto em algum dos 5 dias anteriores; ausência prolongada (férias coletivas, por exemplo) não gera aviso todo dia.
- O turno noturno (entrada antes das 4h) fica fora do alerta.
- Se mais da metade de quem já deveria ter entrado está sem batida, a rodada não avisa ninguém (feriado ou falha na leitura do relógio).

### Alertas legais (CLT)

A aba **Alertas legais** lista, no mês, por funcionário e dia:

| Alerta | Regra | Como a tela calcula |
|---|---|---|
| Tolerância excedida | art. 58, § 1º: até 5 min por marcação e 10 min no dia não contam | entrada e saída comparadas com o horário habitual da jornada |
| Interjornada | art. 66: 11 h de descanso entre jornadas | última batida de um dia até a primeira do seguinte |
| Intrajornada | art. 71: 1 h de intervalo acima de 6 h de jornada | maior intervalo entre as batidas do dia (avisa quando faltam mais de 5 min) |
| Mais de 2 h extras | art. 59: até 2 h além da jornada no dia | horas trabalhadas menos a jornada habitual |

O webservice do Ahgora não informa o horário de cada jornada. O **horário habitual** é a mediana das batidas da própria pessoa naquela jornada no mês (ou da escala, quando ela tem menos de 5 dias). Dias com número ímpar de batidas, o dia de hoje e o turno noturno não são avaliados. É uma triagem; a apuração oficial é a do Ahgora. Tolerância e hora extra do dia aparecem só para o administrador, que é quem enxerga a escala.

Em **Alertas legais → Horário oficial das jornadas**, quem administra o ponto pode informar a entrada, o intervalo e a saída de cada jornada. Onde houver horário oficial, ele substitui o habitual na tolerância, na hora extra do dia e no aviso de quem não bateu o ponto.

### Filtro por período

O filtro **Período** abre um calendário: toque no primeiro e no último dia (ou digite as datas), ou use um atalho (hoje, ontem, esta semana, semana passada, últimos 7 dias, este mês, mês passado, últimos 30 dias). O limite é de 93 dias.

- **Seguem o período:** gráfico por dia, batidas ímpares, alertas legais, horas trabalhadas, ponto diário por funcionário e a exportação.
- **Continuam por mês:** hora extra, banco de horas e faltas e atrasos, que são totais do Ahgora e só existem por mês inteiro (vale o mês do fim do período).
- **Dia em destaque:** o dia das listas "Quem bateu" e "Dia e hora das batidas"; troque pelo campo ao lado ou tocando numa barra do gráfico.

A tela carrega os meses inteiros que cobrem o período, para os alertas legais e a semana terem o contexto em volta, e mostra só o período.

### Tela de acompanhamento

- **Precisa de atenção:** no topo, o que pede ação agora: quem já deveria ter batido hoje e não bateu, interjornada curta de hoje, batidas ímpares e alertas legais do último dia.
- **Cartões em dois grupos:** o dia escolhido e o mês. Cada cartão abre a lista correspondente.
- **Abas fixas** no topo ao rolar, e **gráfico recolhível** nas abas do dia.
- **Atualização automática** a cada 10 minutos, sem interromper quem está digitando.

### Horas trabalhadas

A tela calcula as horas trabalhadas pelas batidas (entrada e saída aos pares): por dia nas listas, com total por semana (segunda a domingo) no **Ponto diário por funcionário**, e de todos na aba **Horas trabalhadas** (dia, semana, mês, média por dia e o total oficial do Ahgora). Semana acima de 44h recebe um selo. Dia com marcação faltando conta só os pares completos; jornada noturna não é somada; intervalo não batido conta como trabalhado.

### Últimos 6 meses

Acima das abas, o painel **Últimos 6 meses** mostra quatro gráficos (batidas ímpares, hora extra lançada no mês, interjornada e intrajornada; em mês fechado quase tudo vai para o banco de horas e a hora extra lançada fica perto de zero, por isso a nota abaixo do gráfico mostra também as horas além do previsto), calculados no banco pela função `ponto_indicadores`. Tocar num mês abre aquele mês. Meses ainda sem batidas aparecem vazios, com o botão **Carregar agora** para buscá-los no Ahgora.

### Relatório diário por e-mail

A função `ponto-relatorio` monta o relatório do dia anterior em PDF (indicadores do dia, alertas legais, batidas ímpares, quem bateu e quem não bateu, horas trabalhadas no dia, na semana e no mês, pendências do mês e últimos meses) e envia por e-mail todo dia às 7:00 (agendamento `ponto-relatorio` no pg_cron).

- **Destinatários e remetente:** em **Controle de ponto → Vínculos e alertas → Relatório diário por e-mail**. Ficam só no banco, não no repositório. Ali também dá para baixar o PDF de qualquer dia e enviar na hora.
- **Envio:** SMTP da caixa remetente (padrão Locaweb: `email-ssl.com.br`, porta 465). Cadastre o segredo `SMTP_SENHA` na função; `SMTP_HOST`, `SMTP_PORTA` e `SMTP_USUARIO` são opcionais.
- **Publicação:** crie a função `ponto-relatorio` com o conteúdo de `supabase/functions/ponto-relatorio/index.ts` e desligue "Verify JWT" (a própria função confere quem chama).

### Registro de acesso

Cada abertura da tela de ponto fica registrada (quem e quando) e aparece em **Administração → Uso → Acessos ao Controle de ponto**, visível só para o administrador.

### Local da batida: em casa ou em rota

Cada batida guarda a localização e o aparelho informados pelo Ahgora. Os horários abrem o Google Maps no ponto da batida, e a coluna **Origem** diz se o aparelho é um celular (usado por uma pessoa só no mês) ou um ponto compartilhado.

Em **Controle de ponto → Endereços** o administrador sobe a planilha com o endereço de cada funcionário (há um modelo para baixar, já com as matrículas). O endereço vira um ponto no mapa pelo OpenStreetMap (só o texto do endereço é enviado) ou pela latitude e longitude informadas na planilha. Batida a até 150 m do endereço (raio ajustável) aparece como **em casa**; mais longe, como **em rota**. O endereço fica visível só para o administrador.

### Exportação

Os botões **Excel** e **PDF** levam o que está na tela: os indicadores e a tabela da aba aberta, com os filtros aplicados. Seguem a mesma regra de proteção de dados das outras telas (vendedor e supervisor não exportam, salvo se liberados no `config.js`).

Se a chave SOAP for trocada no Pontoweb, basta atualizar o segredo `AHGORA_SOAP_KEY`.
