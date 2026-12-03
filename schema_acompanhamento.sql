-- ============================================================
--  MIX CLIENTES — Acompanhamento da equipe junto ao cliente
--  1. Telegram: configuração do robô e vínculo de cada usuário
--  2. Registro de contato com o cliente e lembretes ("voltar dia X")
--  3. Títulos vencidos por cliente (alimentado pelo agente, rotina TIT)
--  4. Ativação da equipe (quem entrou, quem ligou notificação, localização e Telegram)
--  Cole no SQL Editor do Supabase e execute (idempotente).
--  Só acrescenta: nenhuma tabela ou função que o site já usa é alterada
--  (integracao_config e app_config ganham uma coluna cada).
-- ============================================================

-- ------------------------------------------------------------
-- 1. Telegram
-- ------------------------------------------------------------
-- Configuração do robô (só admin lê; o token fica cifrado com a chave do agente)
alter table public.integracao_config add column if not exists telegram jsonb;
-- Nome público do robô (@...), gravado pelo agente; o app usa para montar o link "Conectar Telegram"
alter table public.app_config add column if not exists telegram_bot text;

create table if not exists public.telegram_vinculos (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  codigo        text unique,            -- código de uso único enviado no /start
  codigo_em     timestamptz,
  chat_id       bigint,                 -- preenchido pelo agente quando a pessoa inicia a conversa com o robô
  nome_telegram text,
  vinculado_em  timestamptz
);
alter table public.telegram_vinculos enable row level security;
drop policy if exists telegram_vinculos_select on public.telegram_vinculos;
create policy telegram_vinculos_select on public.telegram_vinculos
  for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists telegram_vinculos_admin on public.telegram_vinculos;
create policy telegram_vinculos_admin on public.telegram_vinculos
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.telegram_vinculos to authenticated;

-- Gera o código que a pessoa envia ao robô (vale 1 dia). Mantém o vínculo atual, se houver.
create or replace function public.telegram_gerar_codigo()
returns text
language plpgsql security definer set search_path = public
as $$
declare v text := replace(gen_random_uuid()::text, '-', '');
begin
  if auth.uid() is null then raise exception 'Não autenticado'; end if;
  insert into public.telegram_vinculos (user_id, codigo, codigo_em)
  values (auth.uid(), v, now())
  on conflict (user_id) do update set codigo = excluded.codigo, codigo_em = excluded.codigo_em;
  return v;
end;
$$;
grant execute on function public.telegram_gerar_codigo() to authenticated;

create or replace function public.telegram_desvincular()
returns void
language sql security definer set search_path = public
as $$
  update public.telegram_vinculos set chat_id = null, nome_telegram = null, vinculado_em = null, codigo = null
   where user_id = auth.uid();
$$;
grant execute on function public.telegram_desvincular() to authenticated;

-- ------------------------------------------------------------
-- 2. Contatos com o cliente e lembretes
-- ------------------------------------------------------------
create table if not exists public.contatos_cliente (
  id               bigserial primary key,
  codcli           integer not null,
  cliente          text,
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  cod_vendedor     integer,
  cod_supervisor   integer,
  tipo             text not null default 'ligacao' check (tipo in ('ligacao','visita','whatsapp','outro')),
  resultado        text not null check (resultado in ('pedido','retornar','sem_interesse','nao_atendeu','outro')),
  retornar_em      date,          -- lembrete: voltar a falar com o cliente neste dia
  obs              text,
  criado_em        timestamptz not null default now(),
  lembrete_feito_em timestamptz   -- quando a pessoa marcou o lembrete como resolvido
);
create index if not exists contatos_cliente_codcli_idx  on public.contatos_cliente (codcli, criado_em desc);
create index if not exists contatos_cliente_vend_idx    on public.contatos_cliente (cod_vendedor, criado_em desc);
create index if not exists contatos_cliente_lembrete_idx on public.contatos_cliente (retornar_em) where retornar_em is not null and lembrete_feito_em is null;
alter table public.contatos_cliente enable row level security;

-- vendedor vê os da carteira dele; supervisor, os da equipe; admin, todos (mesma regra das outras telas)
drop policy if exists contatos_cliente_select on public.contatos_cliente;
create policy contatos_cliente_select on public.contatos_cliente
  for select to authenticated using (user_id = auth.uid() or public.app_pode_ver(cod_vendedor, cod_supervisor));
drop policy if exists contatos_cliente_insert on public.contatos_cliente;
create policy contatos_cliente_insert on public.contatos_cliente
  for insert to authenticated with check (user_id = auth.uid() and public.app_pode_ver(cod_vendedor, cod_supervisor));
-- só quem registrou altera (marcar o lembrete como feito, corrigir a observação)
drop policy if exists contatos_cliente_update on public.contatos_cliente;
create policy contatos_cliente_update on public.contatos_cliente
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists contatos_cliente_admin on public.contatos_cliente;
create policy contatos_cliente_admin on public.contatos_cliente
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.contatos_cliente to authenticated;
grant usage, select on sequence public.contatos_cliente_id_seq to authenticated;

-- ------------------------------------------------------------
-- 3. Títulos vencidos por cliente (rotina TIT do agente)
-- ------------------------------------------------------------
create table if not exists public.titulos_vencidos (
  codcli         integer primary key,
  cliente        text,
  cod_vendedor   integer,
  cod_supervisor integer,
  qtd            integer,       -- títulos vencidos em aberto
  valor          numeric,       -- soma em aberto
  mais_antigo    date,          -- vencimento mais antigo
  dias_atraso    integer,
  bloqueado      boolean
);
create index if not exists titulos_vencidos_vend_idx on public.titulos_vencidos (cod_vendedor);
alter table public.titulos_vencidos enable row level security;
drop policy if exists titulos_vencidos_select on public.titulos_vencidos;
create policy titulos_vencidos_select on public.titulos_vencidos
  for select to authenticated using (public.app_pode_ver(cod_vendedor, cod_supervisor));
drop policy if exists titulos_vencidos_admin on public.titulos_vencidos;
create policy titulos_vencidos_admin on public.titulos_vencidos
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.titulos_vencidos to authenticated;

create table if not exists public.titulos_vencidos_meta (
  id            integer primary key default 1 check (id = 1),
  atualizado_em timestamptz,
  linhas        integer,
  arquivo       text
);
alter table public.titulos_vencidos_meta enable row level security;
drop policy if exists titulos_vencidos_meta_select on public.titulos_vencidos_meta;
create policy titulos_vencidos_meta_select on public.titulos_vencidos_meta for select to authenticated using (true);
drop policy if exists titulos_vencidos_meta_admin on public.titulos_vencidos_meta;
create policy titulos_vencidos_meta_admin on public.titulos_vencidos_meta for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, insert, update on public.titulos_vencidos_meta to authenticated;

create or replace function public.admin_limpar_titulos_vencidos()
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  truncate table public.titulos_vencidos;
end;
$$;
create or replace function public.admin_registrar_upload_titulos_vencidos(p_linhas integer, p_arquivo text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Acesso negado'; end if;
  insert into public.titulos_vencidos_meta (id, atualizado_em, linhas, arquivo)
  values (1, now(), p_linhas, p_arquivo)
  on conflict (id) do update
    set atualizado_em = excluded.atualizado_em, linhas = excluded.linhas, arquivo = excluded.arquivo;
end;
$$;
grant execute on function public.admin_limpar_titulos_vencidos() to authenticated;
grant execute on function public.admin_registrar_upload_titulos_vencidos(integer, text) to authenticated;

-- ------------------------------------------------------------
-- 4. Ativação da equipe: quem está usando o quê
--    Admin vê todos; supervisor vê os vendedores da equipe dele.
-- ------------------------------------------------------------
create or replace function public.equipe_ativacao()
returns table (
  user_id uuid, login text, nome text, role text, cod_vendedor integer, cod_supervisor integer,
  ultimo_acesso timestamptz, tem_push boolean, tem_telegram boolean, presencas_7d bigint, contatos_7d bigint
)
language sql stable security definer set search_path = public, auth
as $$
  with eu as (select p.role, p.cod_supervisor from public.profiles p where p.id = auth.uid()),
  equipe as (
    select distinct c.cod_vendedor from public.clientes c, eu
    where eu.role = 'supervisor' and c.cod_supervisor = eu.cod_supervisor and c.cod_vendedor is not null
  )
  select p.id, p.login, p.nome, p.role, p.cod_vendedor, p.cod_supervisor,
         greatest(u.last_sign_in_at, (select max(a.criado_em) from public.acessos a where a.user_id = p.id)),
         exists (select 1 from public.push_subs s where s.user_id = p.id),
         exists (select 1 from public.telegram_vinculos t where t.user_id = p.id and t.chat_id is not null),
         (select count(*) from public.presencas pr where p.cod_vendedor is not null and pr.cod_vendedor = p.cod_vendedor and pr.data >= current_date - 7),
         (select count(*) from public.contatos_cliente k where k.user_id = p.id and k.criado_em >= now() - interval '7 days')
  from public.profiles p
  left join auth.users u on u.id = p.id
  cross join eu
  where p.role in ('vendedor', 'supervisor')
    and (eu.role = 'admin'
         or (eu.role = 'supervisor' and p.role = 'vendedor' and p.cod_vendedor in (select cod_vendedor from equipe)))
  order by p.role, p.nome;
$$;
grant execute on function public.equipe_ativacao() to authenticated;

select 'acompanhamento: telegram, contatos, títulos vencidos e ativação criados' as resultado;
