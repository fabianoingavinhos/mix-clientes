-- ============================================================
--  MIX CLIENTES — PDF da nota fiscal (DANFE) na tela Canhotos
--  Fila de pedidos do XML da NF, atendida pelo agente do Winthor.
--  O site pede (status 'pendente'); o agente devolve o XML autorizado
--  que o Winthor guarda; o navegador desenha o DANFE em PDF.
--  Cole no SQL Editor do Supabase e execute (idempotente).
--  Só acrescenta: nenhuma tabela ou função existente é alterada.
-- ============================================================
create table if not exists public.nf_xml_pedidos (
  id            bigserial primary key,
  numnota       bigint not null check (numnota > 0),
  numtransvenda bigint,          -- transação da nota no Winthor (quando a consulta de canhoto já informou)
  codfilial     text,            -- desempata notas de mesmo número em filiais diferentes
  status        text not null default 'pendente'
                check (status in ('pendente','ok','nao_encontrada','erro')),
  mensagem      text,
  xml           text,            -- XML da NF-e (apagado pelo agente depois de 2 dias)
  info          jsonb,           -- { numtransvenda, filial, cancelada, chave, protocolo }
  pedido_por    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  criado_em     timestamptz not null default now(),
  concluido_em  timestamptz
);
create index if not exists nf_xml_pedidos_pendente_idx on public.nf_xml_pedidos (id) where status = 'pendente';
create index if not exists nf_xml_pedidos_quem_idx     on public.nf_xml_pedidos (pedido_por, numnota, criado_em desc);

alter table public.nf_xml_pedidos enable row level security;

-- Cada pessoa vê só os próprios pedidos (o XML tem dados fiscais do cliente)
drop policy if exists nf_xml_pedidos_select on public.nf_xml_pedidos;
create policy nf_xml_pedidos_select on public.nf_xml_pedidos
  for select to authenticated using (pedido_por = auth.uid() and public.tem_permissao('canhotos'));

-- Só quem tem a rotina Canhotos pede, em nome próprio e sempre como 'pendente'
drop policy if exists nf_xml_pedidos_insert on public.nf_xml_pedidos;
create policy nf_xml_pedidos_insert on public.nf_xml_pedidos
  for insert to authenticated
  with check (public.tem_permissao('canhotos') and pedido_por = auth.uid()
              and status = 'pendente' and xml is null and info is null and concluido_em is null);

-- Quem responde e limpa é o agente (login de administrador)
drop policy if exists nf_xml_pedidos_admin on public.nf_xml_pedidos;
create policy nf_xml_pedidos_admin on public.nf_xml_pedidos
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

grant select, insert, update, delete on public.nf_xml_pedidos to authenticated;
grant usage, select on sequence public.nf_xml_pedidos_id_seq to authenticated;

select 'nf em pdf: fila de pedidos do XML criada' as resultado;
