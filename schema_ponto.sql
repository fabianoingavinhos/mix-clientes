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
--    Somente o administrador enxerga os dados (RLS).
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

alter table public.ponto_funcionarios enable row level security;
alter table public.ponto_batidas      enable row level security;
alter table public.ponto_resultados   enable row level security;
alter table public.ponto_sync         enable row level security;

-- Leitura só para o administrador. Não há política de escrita: quem grava é a
-- Edge Function, com a chave service_role (que ignora o RLS).
drop policy if exists ponto_funcionarios_admin on public.ponto_funcionarios;
create policy ponto_funcionarios_admin on public.ponto_funcionarios for select using (public.is_admin());
drop policy if exists ponto_batidas_admin on public.ponto_batidas;
create policy ponto_batidas_admin on public.ponto_batidas for select using (public.is_admin());
drop policy if exists ponto_resultados_admin on public.ponto_resultados;
create policy ponto_resultados_admin on public.ponto_resultados for select using (public.is_admin());
drop policy if exists ponto_sync_admin on public.ponto_sync;
create policy ponto_sync_admin on public.ponto_sync for select using (public.is_admin());

-- ------------------------------------------------------------
-- OPCIONAL: atualização automática (a cada 15 min, das 6h às 20h, horário de Recife)
-- Requer as extensões pg_cron e pg_net (Database > Extensions) e o segredo
-- PONTO_CRON_SECRET cadastrado na função. Troque <PROJETO> e <SEGREDO> e execute:
--
-- select cron.schedule('ponto-sync', '*/15 9-23 * * *', $$
--   select net.http_post(
--     url := 'https://<PROJETO>.supabase.co/functions/v1/ponto-sync',
--     headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', '<SEGREDO>'),
--     body := '{}'::jsonb);
-- $$);
-- ------------------------------------------------------------
