-- ============================================================
--  MIX CLIENTES — Controle de ponto (TOTVS RH Ponto / Ahgora)
--  Cole este arquivo inteiro no SQL Editor do Supabase e execute.
--  Pode ser executado mais de uma vez (idempotente).
--  Pré-requisito: schema.sql já executado (profiles, is_admin).
--
--  Como funciona:
--    A Edge Function "ponto-sync" (pasta supabase/functions/ponto-sync) chama o
--    webservice SOAP do Ahgora com a chave guardada como SEGREDO do Supabase
--    (AHGORA_SOAP_KEY) e grava nestas tabelas. A chave NUNCA vai para o site
--    nem para o repositório. A tela ponto.html só lê estas tabelas.
--    Quem enxerga o quê (RLS): o administrador vê todos; cada usuário vê o próprio
--    ponto (profiles.ponto_matricula liga o usuário ao cadastro do Ahgora); o
--    supervisor vê também o ponto dos vendedores da sua equipe.
--    Alertas: a função ponto_gerar_alertas() avisa quem não bateu o ponto depois
--    do horário habitual de entrada (funcionário, supervisor e administradores).
-- ============================================================

create table if not exists public.ponto_funcionarios (
  pis            text primary key,
  matricula      text,
  nome           text not null,
  departamento   text,
  cargo          text,
  admissao       text,
  demissao       text,
  ativo          boolean not null default true,
  atualizado_em  timestamptz not null default now()
);
create index if not exists ponto_funcionarios_matricula_idx on public.ponto_funcionarios (matricula);

create table if not exists public.ponto_batidas (
  pis   text not null,
  data  date not null,
  hora  time not null,
  nsr   text,
  primary key (pis, data, hora)
);
create index if not exists ponto_batidas_data_idx on public.ponto_batidas (data);
-- Onde e em que aparelho a batida foi feita (o Ahgora manda a localização e o código do aparelho).
alter table public.ponto_batidas add column if not exists lat  double precision;
alter table public.ponto_batidas add column if not exists lng  double precision;
alter table public.ponto_batidas add column if not exists nrep text;

-- Totais apurados pelo Ahgora por funcionário e competência (1º dia do mês).
-- "valor" fica como o Ahgora devolve: horas em "HH:MM" (pode ser negativo) ou dias.
create table if not exists public.ponto_resultados (
  matricula    text not null,
  competencia  date not null,
  nome         text not null,
  valor        text,
  primary key (matricula, competencia, nome)
);

create table if not exists public.ponto_sync (
  id            integer primary key default 1 check (id = 1),
  ultimo_sync   timestamptz,
  status        text,
  mensagem      text,
  competencia   date,
  funcionarios  integer,
  batidas       integer
);
insert into public.ponto_sync (id) values (1) on conflict (id) do nothing;

alter table public.ponto_sync add column if not exists ultimo_completo timestamptz;

-- Liga o usuário do app ao cadastro do Ahgora (matrícula).
alter table public.profiles add column if not exists ponto_matricula text;
create index if not exists profiles_ponto_matricula_idx on public.profiles (ponto_matricula);

-- Escala de cada funcionário por dia (o Ahgora informa a escala e a jornada, não o horário).
create table if not exists public.ponto_escala (
  matricula      text not null,
  data           date not null,
  escala         text,
  jornada        text,
  atualizado_em  timestamptz not null default now(),
  primary key (matricula, data)
);
create index if not exists ponto_escala_data_idx on public.ponto_escala (data);

-- Afastamentos (férias, atestado, dispensa de marcação...): quem está afastado não gera alerta.
create table if not exists public.ponto_afastamentos (
  cod            text primary key,
  matricula      text not null,
  motivo         text,
  inicio         date not null,
  fim            date not null,
  atualizado_em  timestamptz not null default now()
);
create index if not exists ponto_afastamentos_mat_idx on public.ponto_afastamentos (matricula, inicio, fim);

-- Alertas já enviados (um por funcionário por dia).
create table if not exists public.ponto_alertas (
  pis               text not null,
  data              date not null,
  entrada_prevista  time,
  criado_em         timestamptz not null default now(),
  primary key (pis, data)
);

-- Configuração dos alertas (uma linha). cron_token é gerado pelo próprio banco e
-- autentica as chamadas do agendador à Edge Function.
create table if not exists public.ponto_config (
  id              integer primary key default 1 check (id = 1),
  alertas_ativos  boolean not null default true,
  tolerancia_min  integer not null default 15 check (tolerancia_min between 0 and 240),
  cron_token      text not null default gen_random_uuid()::text
);
insert into public.ponto_config (id) values (1) on conflict (id) do nothing;

-- ------------------------------------------------------------
-- QUEM VÊ O QUÊ
-- ------------------------------------------------------------
-- Gestor do ponto: o administrador e quem tem a rotina "ponto" marcada em
-- Administração > Usuários (por exemplo, um usuário do RH com perfil Financeiro e só
-- essa rotina: ele entra no app e enxerga apenas o Controle de ponto, com todos os funcionários).
alter table public.profiles add column if not exists permissoes text[] not null default '{}';
create or replace function public.ponto_gestor()
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce((
    select p.role = 'admin' or 'ponto' = any(coalesce(p.permissoes, '{}'))
    from public.profiles p where p.id = auth.uid()), false);
$$;
grant execute on function public.ponto_gestor() to authenticated;

create or replace function public.ponto_matriculas_visiveis()
returns setof text
language sql stable security definer set search_path = public
as $$
  with eu as (select p.role, p.cod_supervisor, p.ponto_matricula from public.profiles p where p.id = auth.uid())
  select eu.ponto_matricula from eu where eu.ponto_matricula is not null
  union
  select p.ponto_matricula
  from public.profiles p, eu
  where eu.role = 'supervisor' and p.role = 'vendedor' and p.ponto_matricula is not null
    and p.cod_vendedor in (select c.cod_vendedor from public.clientes c where c.cod_supervisor = eu.cod_supervisor and c.cod_vendedor is not null);
$$;

create or replace function public.ponto_pis_visiveis()
returns setof text
language sql stable security definer set search_path = public
as $$
  select f.pis from public.ponto_funcionarios f where f.matricula in (select public.ponto_matriculas_visiveis());
$$;
grant execute on function public.ponto_matriculas_visiveis() to authenticated;
grant execute on function public.ponto_pis_visiveis() to authenticated;

alter table public.ponto_funcionarios enable row level security;
alter table public.ponto_batidas      enable row level security;
alter table public.ponto_resultados   enable row level security;
alter table public.ponto_sync         enable row level security;
alter table public.ponto_escala       enable row level security;
alter table public.ponto_afastamentos enable row level security;
alter table public.ponto_alertas      enable row level security;
alter table public.ponto_config       enable row level security;

-- ponto_gestor() vai dentro de (select ...) para ser avaliada uma vez por consulta, e não uma vez
-- por linha (são milhares de batidas por mês).
-- Não há política de escrita nas tabelas de dados: quem grava é a Edge Function,
-- com a chave service_role (que ignora o RLS).
drop policy if exists ponto_funcionarios_admin on public.ponto_funcionarios;
drop policy if exists ponto_funcionarios_ver on public.ponto_funcionarios;
create policy ponto_funcionarios_ver on public.ponto_funcionarios for select to authenticated
  using ((select public.ponto_gestor()) or matricula in (select public.ponto_matriculas_visiveis()));
drop policy if exists ponto_batidas_admin on public.ponto_batidas;
drop policy if exists ponto_batidas_ver on public.ponto_batidas;
create policy ponto_batidas_ver on public.ponto_batidas for select to authenticated
  using ((select public.ponto_gestor()) or pis in (select public.ponto_pis_visiveis()));
drop policy if exists ponto_resultados_admin on public.ponto_resultados;
drop policy if exists ponto_resultados_ver on public.ponto_resultados;
create policy ponto_resultados_ver on public.ponto_resultados for select to authenticated
  using ((select public.ponto_gestor()) or matricula in (select public.ponto_matriculas_visiveis()));
drop policy if exists ponto_sync_admin on public.ponto_sync;
drop policy if exists ponto_sync_ver on public.ponto_sync;
create policy ponto_sync_ver on public.ponto_sync for select to authenticated using (true);
drop policy if exists ponto_escala_admin on public.ponto_escala;
create policy ponto_escala_admin on public.ponto_escala for select to authenticated using ((select public.ponto_gestor()));
drop policy if exists ponto_afastamentos_admin on public.ponto_afastamentos;
create policy ponto_afastamentos_admin on public.ponto_afastamentos for select to authenticated using ((select public.ponto_gestor()));
drop policy if exists ponto_alertas_admin on public.ponto_alertas;
create policy ponto_alertas_admin on public.ponto_alertas for select to authenticated using ((select public.ponto_gestor()));

-- A configuração (com o cron_token) não é lida direto pela tela: só pelas funções abaixo.
create or replace function public.ponto_config_ler()
returns table (alertas_ativos boolean, tolerancia_min integer)
language sql stable security definer set search_path = public
as $$
  select c.alertas_ativos, c.tolerancia_min from public.ponto_config c where c.id = 1 and public.ponto_gestor();
$$;
create or replace function public.ponto_config_gravar(p_alertas_ativos boolean, p_tolerancia_min integer)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.ponto_gestor() then raise exception 'Acesso negado'; end if;
  update public.ponto_config set alertas_ativos = p_alertas_ativos, tolerancia_min = greatest(0, least(240, p_tolerancia_min)) where id = 1;
end $$;
-- Vínculo usuário do app <-> matrícula do Ahgora (só o administrador).
create or replace function public.ponto_vincular(p_user uuid, p_matricula text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  update public.profiles set ponto_matricula = nullif(trim(p_matricula), '') where id = p_user;
end $$;
grant execute on function public.ponto_config_ler() to authenticated;
grant execute on function public.ponto_config_gravar(boolean, integer) to authenticated;
grant execute on function public.ponto_vincular(uuid, text) to authenticated;

-- ------------------------------------------------------------
-- ENDEREÇO DOS FUNCIONÁRIOS: a batida foi em casa ou em rota?
--
-- O administrador sobe uma planilha com o endereço de cada funcionário. O endereço e
-- o ponto no mapa ficam visíveis só para o administrador; os demais perfis recebem
-- apenas a distância de cada batida até a casa (função ponto_onde).
-- ------------------------------------------------------------
create table if not exists public.ponto_enderecos (
  matricula      text primary key,
  endereco       text,
  lat            double precision,
  lng            double precision,
  situacao       text not null default 'pendente' check (situacao in ('pendente','localizado','nao_encontrado','manual')),
  atualizado_em  timestamptz not null default now()
);
alter table public.ponto_enderecos enable row level security;
drop policy if exists ponto_enderecos_admin on public.ponto_enderecos;
create policy ponto_enderecos_admin on public.ponto_enderecos for all to authenticated
  using ((select public.ponto_gestor())) with check ((select public.ponto_gestor()));

-- Raio (em metros) em volta do endereço que conta como "em casa".
alter table public.ponto_config add column if not exists raio_casa_m integer not null default 150;

create or replace function public.ponto_raio_ler()
returns integer
language sql stable security definer set search_path = public
as $$ select c.raio_casa_m from public.ponto_config c where c.id = 1; $$;

create or replace function public.ponto_raio_gravar(p_raio integer)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.ponto_gestor() then raise exception 'Acesso negado'; end if;
  update public.ponto_config set raio_casa_m = greatest(20, least(5000, p_raio)) where id = 1;
end $$;

-- Distância (m) de cada batida com localização até o endereço do funcionário, só para
-- as batidas que quem chama pode ver. Devolve [[pis, data, "HH:MM", metros], ...].
create or replace function public.ponto_onde(p_ini date, p_fim date)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_array(b.pis, b.data, to_char(b.hora, 'HH24:MI'),
           round(2 * 6371000 * asin(least(1, sqrt(
             power(sin(radians(b.lat - e.lat) / 2), 2)
             + cos(radians(e.lat)) * cos(radians(b.lat)) * power(sin(radians(b.lng - e.lng) / 2), 2)))))::integer)), '[]'::jsonb)
  from public.ponto_batidas b
  join public.ponto_funcionarios f on f.pis = b.pis
  join public.ponto_enderecos e on e.matricula = f.matricula and e.lat is not null and e.lng is not null
  where b.data between p_ini and p_fim and b.lat is not null and b.lng is not null
    and (public.ponto_gestor() or b.pis in (select public.ponto_pis_visiveis()));
$$;
grant execute on function public.ponto_raio_ler() to authenticated;
grant execute on function public.ponto_raio_gravar(integer) to authenticated;
grant execute on function public.ponto_onde(date, date) to authenticated;

-- ------------------------------------------------------------
-- HORÁRIO OFICIAL DAS JORNADAS (opcional)
-- O Ahgora não informa o horário de cada jornada pelo webservice. Quem administra o
-- ponto pode informar aqui a entrada, o intervalo e a saída de cada jornada; onde
-- houver horário oficial, ele substitui o horário habitual nos alertas.
-- ------------------------------------------------------------
create table if not exists public.ponto_jornadas (
  escala         text not null,
  jornada        text not null,
  entrada        time,
  intervalo_ini  time,
  intervalo_fim  time,
  saida          time,
  atualizado_em  timestamptz not null default now(),
  primary key (escala, jornada)
);
alter table public.ponto_jornadas enable row level security;
drop policy if exists ponto_jornadas_gestor on public.ponto_jornadas;
create policy ponto_jornadas_gestor on public.ponto_jornadas for all to authenticated
  using ((select public.ponto_gestor())) with check ((select public.ponto_gestor()));

-- ------------------------------------------------------------
-- INDICADORES DOS ÚLTIMOS MESES (gráfico da tela)
-- Mesma regra da tela: batida ímpar = dia com número ímpar de marcações (sem contar hoje);
-- interjornada = menos de 11h entre a saída de um dia e a entrada do seguinte;
-- intrajornada = mais de 6h trabalhadas com intervalo menor que o mínimo (ou sem intervalo).
-- Interjornada e intrajornada só de funcionários ativos; turno que vira a noite fica de fora.
-- ------------------------------------------------------------
create or replace function public.ponto_indicadores(p_fim date default null, p_meses integer default 6, p_min_intervalo integer default 60)
returns jsonb
language sql stable security definer set search_path = public
as $$
  with par as (
    select date_trunc('month', coalesce(p_fim, (now() at time zone 'America/Recife')::date))::date as m_fim,
           (now() at time zone 'America/Recife')::date as hoje,
           greatest(1, least(coalesce(p_meses, 6), 12)) as n,
           ((select public.ponto_gestor()) or coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
              nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role') = 'service_role') as gestor  -- a função do relatório lê tudo
  ),
  meses as (select (par.m_fim - make_interval(months => g))::date as mes from par cross join lateral generate_series(0, par.n - 1) g),
  d as (
    select b.pis, b.data, date_trunc('month', b.data)::date as mes, count(*)::integer as n,
           array_agg((extract(epoch from b.hora) / 60)::integer order by b.hora) as m
    from public.ponto_batidas b cross join par
    where b.data >= (select min(mes) from meses) and b.data < (par.m_fim + interval '1 month')
      and (par.gestor or b.pis in (select public.ponto_pis_visiveis()))
    group by b.pis, b.data
  ),
  x as (
    select d.*, (d.m[1] < 240) as noturno, (d.pis in (select f.pis from public.ponto_funcionarios f where f.ativo)) as ativo,
           lag(d.data) over w as d_ant, lag(d.m[d.n]) over w as ult_ant, lag(d.m[1] < 240) over w as not_ant
    from d window w as (partition by d.pis, d.mes order by d.data)
  ),
  y as (
    select x.*,
      (select coalesce(sum(x.m[2 * i] - x.m[2 * i - 1]), 0) from generate_series(1, x.n / 2) i) as trab,
      (select coalesce(max(x.m[2 * i + 1] - x.m[2 * i]), 0) from generate_series(1, x.n / 2 - 1) i) as intervalo
    from x
  ),
  ind as (
    select y.mes,
      count(*)::integer as dias_pessoa, sum(y.n)::integer as batidas,
      count(*) filter (where y.n % 2 = 1 and y.data <> par.hoje)::integer as impares,
      count(*) filter (where y.ativo and not y.noturno and y.d_ant = y.data - 1 and not y.not_ant and 1440 - y.ult_ant + y.m[1] < 660)::integer as inter,
      count(*) filter (where y.ativo and not y.noturno and y.data <> par.hoje and y.n % 2 = 0 and y.trab > 360 and y.intervalo < greatest(15, coalesce(p_min_intervalo, 60)) - 5)::integer as intra
    from y cross join par group by y.mes
  ),
  he as (
    select r.competencia as mes, count(distinct r.matricula)::integer as com_totais,
      coalesce(sum(case when r.nome ~* '^hora extra' and r.nome !~* '\(dias\)' and r.valor ~ '^\s*\d+:\d{2}\s*$'
        then split_part(btrim(r.valor), ':', 1)::integer * 60 + split_part(btrim(r.valor), ':', 2)::integer else 0 end), 0)::integer as he_min,
      coalesce(sum(case when r.nome ~* '^horas mensais positivas$' and r.valor ~ '^\s*\d+:\d{2}\s*$'
        then split_part(btrim(r.valor), ':', 1)::integer * 60 + split_part(btrim(r.valor), ':', 2)::integer else 0 end), 0)::integer as pos_min
    from public.ponto_resultados r cross join par
    where r.competencia in (select mes from meses)
      and r.matricula in (select f.matricula from public.ponto_funcionarios f where f.ativo and (par.gestor or f.pis in (select public.ponto_pis_visiveis())))
    group by r.competencia
  )
  select coalesce(jsonb_agg(jsonb_build_object('mes', to_char(ms.mes, 'YYYY-MM'),
           'batidas', coalesce(i.batidas, 0), 'impares', coalesce(i.impares, 0), 'inter', coalesce(i.inter, 0), 'intra', coalesce(i.intra, 0),
           'he_min', coalesce(h.he_min, 0), 'pos_min', coalesce(h.pos_min, 0), 'com_totais', coalesce(h.com_totais, 0)) order by ms.mes), '[]'::jsonb)
  from meses ms left join ind i on i.mes = ms.mes left join he h on h.mes = ms.mes;
$$;
revoke all on function public.ponto_indicadores(date, integer, integer) from public, anon;
grant execute on function public.ponto_indicadores(date, integer, integer) to authenticated, service_role;

-- ------------------------------------------------------------
-- RELATÓRIO DIÁRIO POR E-MAIL (função ponto-relatorio)
-- Os destinatários ficam só no banco (cadastre pela tela, em Vínculos e alertas).
-- ------------------------------------------------------------
alter table public.ponto_config add column if not exists relatorio_ativo     boolean not null default true;
alter table public.ponto_config add column if not exists relatorio_emails    text[]  not null default '{}';
alter table public.ponto_config add column if not exists relatorio_remetente text;
alter table public.ponto_config add column if not exists relatorio_ultimo    timestamptz;
alter table public.ponto_config add column if not exists relatorio_status    text;

create or replace function public.ponto_relatorio_ler()
returns table (ativo boolean, emails text[], remetente text, ultimo timestamptz, status text)
language sql stable security definer set search_path = public
as $$
  select c.relatorio_ativo, c.relatorio_emails, c.relatorio_remetente, c.relatorio_ultimo, c.relatorio_status
  from public.ponto_config c where c.id = 1 and public.ponto_gestor();
$$;
create or replace function public.ponto_relatorio_gravar(p_ativo boolean, p_emails text[], p_remetente text)
returns void
language plpgsql security definer set search_path = public
as $$
declare v_emails text[];
begin
  if not public.ponto_gestor() then raise exception 'Acesso negado'; end if;
  select coalesce(array_agg(distinct e), '{}') into v_emails
  from (select lower(btrim(x)) as e from unnest(coalesce(p_emails, '{}')) x) t
  where e ~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+[.][^[:space:]@<>,;]+$';
  if coalesce(array_length(v_emails, 1), 0) > 20 then raise exception 'No máximo 20 destinatários'; end if;
  update public.ponto_config set relatorio_ativo = coalesce(p_ativo, true), relatorio_emails = v_emails,
         relatorio_remetente = nullif(lower(btrim(coalesce(p_remetente, ''))), '') where id = 1;
end $$;
revoke all on function public.ponto_relatorio_ler() from public, anon;
revoke all on function public.ponto_relatorio_gravar(boolean, text[], text) from public, anon;
grant execute on function public.ponto_relatorio_ler() to authenticated;
grant execute on function public.ponto_relatorio_gravar(boolean, text[], text) to authenticated;

-- ------------------------------------------------------------
-- REGISTRO DE ACESSO À TELA DE PONTO (Administração → Uso)
-- ------------------------------------------------------------
alter table public.acessos drop constraint if exists acessos_tipo_check;
alter table public.acessos add constraint acessos_tipo_check
  check (tipo in ('acesso','consulta','roteiro','clientes','metas','app','ponto')) not valid;

-- ------------------------------------------------------------
-- ALERTA DE QUEM NÃO BATEU O PONTO
--
-- O Ahgora informa a escala e a jornada de cada dia, mas não o horário de entrada.
-- O horário habitual de cada jornada é a mediana da primeira batida dos últimos 45
-- dias. Jornadas em que menos de 60% das pessoas batem ponto são tratadas como folga
-- (domingo, por exemplo). Jornadas que começam antes das 4h (turno noturno, que
-- atravessa a meia-noite) ficam fora do alerta.
-- Só entra no alerta quem bateu ponto em algum dos 5 dias anteriores.
-- ------------------------------------------------------------
create or replace function public.ponto_previstos(p_data date, p_agora time, p_tolerancia integer)
returns table (pis text, matricula text, nome text, departamento text, entrada_prevista time, bateu boolean)
language sql stable security definer set search_path = public
as $$
  with primeira as (
    select b.pis, b.data, min(b.hora) as h
    from public.ponto_batidas b
    where b.data >= p_data - 45 and b.data < p_data
    group by b.pis, b.data
  ),
  hist as (
    select e.escala, e.jornada, p.h
    from public.ponto_escala e
    join public.ponto_funcionarios f on f.matricula = e.matricula and f.ativo
    left join primeira p on p.pis = f.pis and p.data = e.data
    where e.data >= p_data - 45 and e.data < p_data and e.escala is not null
      and not exists (select 1 from public.ponto_afastamentos a where a.matricula = e.matricula and e.data between a.inicio and a.fim)
  ),
  jornadas as (
    select h.escala, h.jornada, count(*) as dias, count(h.h) as com_batida,
           (percentile_cont(0.5) within group (order by extract(epoch from h.h)))::integer as mediana_s
    from hist h
    group by h.escala, h.jornada
  )
  select f.pis, f.matricula, f.nome, f.departamento,
         (time '00:00' + make_interval(secs => x.ent_s)) as entrada_prevista,
         exists (select 1 from public.ponto_batidas b where b.pis = f.pis and b.data = p_data) as bateu
  from public.ponto_escala e
  join public.ponto_funcionarios f on f.matricula = e.matricula and f.ativo
  join jornadas j on j.escala is not distinct from e.escala and j.jornada is not distinct from e.jornada
  left join public.ponto_jornadas pj on pj.escala = e.escala and pj.jornada = e.jornada
  -- entrada oficial, se informada; senão, a habitual
  cross join lateral (select coalesce(extract(epoch from pj.entrada)::integer, j.mediana_s) as ent_s) x
  where e.data = p_data and e.escala is not null
    and j.dias >= 5 and j.com_batida >= 0.6 * j.dias
    and x.ent_s >= 4 * 3600
    and x.ent_s + p_tolerancia * 60 <= extract(epoch from p_agora)
    and not exists (select 1 from public.ponto_afastamentos a where a.matricula = f.matricula and p_data between a.inicio and a.fim)
    -- só quem bateu ponto em algum dos 5 dias anteriores: ausência prolongada (férias
    -- coletivas, por exemplo, que não aparecem nos afastamentos) não gera aviso todo dia
    and exists (select 1 from public.ponto_batidas b where b.pis = f.pis and b.data >= p_data - 5 and b.data < p_data);
$$;

create or replace function public.ponto_gerar_alertas(p_data date default null, p_agora time default null)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_data   date := coalesce(p_data, (now() at time zone 'America/Recife')::date);
  v_agora  time := coalesce(p_agora, (now() at time zone 'America/Recife')::time);
  v_ativos boolean;
  v_tol    integer;
  v_prev   integer;
  v_falta  integer;
  v_n      integer;
  v_nomes  text;
  v_link   text := 'app.html#pg/ponto.html';
begin
  select c.alertas_ativos, c.tolerancia_min into v_ativos, v_tol from public.ponto_config c where c.id = 1;
  if not coalesce(v_ativos, true) then return 0; end if;
  v_tol := coalesce(v_tol, 15);
  -- Sem a lista de afastamentos em dia (lida pela atualização completa), quem está de
  -- férias ou de atestado receberia aviso: nesse caso não avisa ninguém.
  if not exists (select 1 from public.ponto_afastamentos a where a.atualizado_em > now() - interval '26 hours') then return 0; end if;

  select count(*), count(*) filter (where not p.bateu) into v_prev, v_falta
  from public.ponto_previstos(v_data, v_agora, v_tol) p;
  -- Se mais da metade de quem já deveria ter entrado está sem batida, é feriado ou
  -- falha na leitura do relógio: não avisa ninguém nesta rodada.
  if v_prev >= 10 and v_falta > v_prev / 2.0 then return 0; end if;

  with novos as (
    insert into public.ponto_alertas (pis, data, entrada_prevista)
    select p.pis, v_data, p.entrada_prevista
    from public.ponto_previstos(v_data, v_agora, v_tol) p
    where not p.bateu
    on conflict (pis, data) do nothing
    returning pis, entrada_prevista
  ),
  det as (
    select n.pis, n.entrada_prevista, f.matricula, f.nome
    from novos n join public.ponto_funcionarios f on f.pis = n.pis
  ),
  proprio as (
    insert into public.notificacoes (user_id, tipo, titulo, corpo, link, chave)
    select pr.id, 'ponto', 'Você ainda não bateu o ponto hoje',
           'Sua entrada costuma ser às ' || to_char(d.entrada_prevista, 'HH24:MI') || '. Registre o ponto ou avise o seu gestor.',
           v_link, 'ponto:' || v_data || ':' || d.pis
    from det d join public.profiles pr on pr.ponto_matricula = d.matricula
    on conflict (user_id, chave) do nothing
    returning 1
  ),
  superior as (
    insert into public.notificacoes (user_id, tipo, titulo, corpo, link, chave)
    select distinct s.id, 'ponto', d.nome || ' ainda não bateu o ponto',
           'Entrada habitual às ' || to_char(d.entrada_prevista, 'HH24:MI') || '.',
           v_link, 'ponto:' || v_data || ':' || d.pis
    from det d
    join public.profiles pr on pr.ponto_matricula = d.matricula and pr.role = 'vendedor' and pr.cod_vendedor is not null
    join (select distinct c.cod_vendedor, c.cod_supervisor from public.clientes c
          where c.cod_vendedor is not null and c.cod_supervisor is not null) c on c.cod_vendedor = pr.cod_vendedor
    join public.profiles s on s.role = 'supervisor' and s.cod_supervisor = c.cod_supervisor and s.id <> pr.id
    on conflict (user_id, chave) do nothing
    returning 1
  )
  select count(*), string_agg(d.nome, ', ' order by d.nome) into v_n, v_nomes from det d;

  if coalesce(v_n, 0) = 0 then return 0; end if;

  -- Administradores: um aviso por rodada, com os nomes.
  insert into public.notificacoes (user_id, tipo, titulo, corpo, link, chave)
  select a.id, 'ponto', v_n || ' funcionário(s) sem batida de ponto', v_nomes, v_link,
         'ponto:' || v_data || ':adm:' || to_char(v_agora, 'HH24MI')
  from public.profiles a where a.role = 'admin'
  on conflict (user_id, chave) do nothing;

  return v_n;
end $$;
revoke all on function public.ponto_previstos(date, time, integer) from public, anon, authenticated;
revoke all on function public.ponto_gerar_alertas(date, time) from public, anon, authenticated;
grant execute on function public.ponto_previstos(date, time, integer) to service_role;
grant execute on function public.ponto_gerar_alertas(date, time) to service_role;

-- ------------------------------------------------------------
-- ATUALIZAÇÃO AUTOMÁTICA (pg_cron + pg_net), das 5h às 21h de Recife:
--   a cada 10 min: batidas de hoje + alertas          (modo "rapido")
--   a cada hora:   mês inteiro, totais e afastamentos (modo "completo")
--   a cada 10 min: escala do mês, aos poucos          (modo "escala"; não faz nada se já estiver em dia)
-- ------------------------------------------------------------
do $$
declare
  v_url text := 'https://izyvhrjzoacaizlecdkl.supabase.co/functions/v1/ponto-sync';
  v_cmd text := $c$
    select net.http_post(
      url := %L,
      headers := jsonb_build_object('Content-Type', 'application/json',
                                    'x-cron-secret', (select cron_token from public.ponto_config where id = 1)),
      body := %L::jsonb,
      timeout_milliseconds := 300000);
  $c$;
begin
  create extension if not exists pg_net;
  create extension if not exists pg_cron;
  perform cron.schedule('ponto-rapido',   '*/10 8-23 * * *',   format(v_cmd, v_url, '{"modo":"rapido"}'));
  perform cron.schedule('ponto-completo', '7 8-23 * * *',      format(v_cmd, v_url, '{"modo":"completo"}'));
  -- relatório do dia anterior por e-mail, todo dia às 07:00 de Recife (10:00 UTC)
  perform cron.schedule('ponto-relatorio', '0 10 * * *',       format(v_cmd, replace(v_url, 'ponto-sync', 'ponto-relatorio'), '{"modo":"enviar"}'));
  perform cron.schedule('ponto-escala',   '3-59/10 * * * *',   format(v_cmd, v_url, '{"modo":"escala"}'));
exception when others then
  raise notice 'Agendamento automático não criado (%). Ative pg_cron e pg_net em Database > Extensions e execute de novo.', sqlerrm;
end $$;

select 'ponto: tabelas, permissões, alertas e agendamento criados' as resultado;
