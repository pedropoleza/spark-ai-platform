-- H144: reserva de chaves de conta do CRM.
--
-- Toda chave de conta nasce da chave da agência. Quando a da agência morre, param todas as contas
-- de uma vez (36 h em 21/09, 14 h em 19/12/2026). Mas cada chave de conta vem com a sua PRÓPRIA
-- renovação, que não passa pela da agência. Aqui fica guardada uma por conta em uso; só é lida
-- quando a emissão normal falha.
create table if not exists ghl_reserva_de_conta (
  location_id   text primary key,
  company_id    text not null,
  access_token  text not null,
  refresh_token text not null,
  expires_at    timestamptz not null,
  updated_at    timestamptz not null default now()
);

comment on table ghl_reserva_de_conta is
  'Uma chave de conta do CRM por conta em uso, com renovação própria (H144). Só é lida quando a chave da agência não emite. Escrita: cron refresh-ghl-token, 1x por dia.';

alter table ghl_reserva_de_conta enable row level security;
-- Sem policy: só a service_role lê e grava.
