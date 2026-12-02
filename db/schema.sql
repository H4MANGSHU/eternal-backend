-- EternalHouse schema (PostgreSQL 16). Idempotent.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- D1: Users & Auth Tokens
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_sub    text UNIQUE,
  email         text NOT NULL UNIQUE,
  name          text NOT NULL DEFAULT '',
  picture       text,
  role          text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
  email_verified boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login    timestamptz
);

CREATE TABLE IF NOT EXISTS sessions (
  sid     text PRIMARY KEY,
  sess    jsonb NOT NULL,
  expire  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expire_idx ON sessions (expire);

-- D2: Product Catalog
CREATE TABLE IF NOT EXISTS products (
  id            serial PRIMARY KEY,
  record_id     text NOT NULL UNIQUE,
  slug          text NOT NULL UNIQUE,
  name          text NOT NULL,
  brand         text NOT NULL,
  category      text NOT NULL,
  subcategory   text NOT NULL DEFAULT '',
  gender        text NOT NULL DEFAULT 'Unisex',
  price_usd     numeric(10,2) NOT NULL CHECK (price_usd >= 0),
  price_inr     integer NOT NULL CHECK (price_inr BETWEEN 49 AND 499 AND (price_inr % 100 IN (49, 99))),
  stock         integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
  section       text NOT NULL DEFAULT '',
  demand_signal text NOT NULL DEFAULT '',
  evidence_type text NOT NULL DEFAULT '',
  source        text NOT NULL DEFAULT '',
  source_link   text NOT NULL DEFAULT '',
  year          integer,
  rank          integer NOT NULL DEFAULT 9999,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS products_cat_idx ON products (category) WHERE active;
CREATE INDEX IF NOT EXISTS products_price_idx ON products (price_inr) WHERE active;
CREATE INDEX IF NOT EXISTS products_rank_idx ON products (rank) WHERE active;

CREATE TABLE IF NOT EXISTS product_media (
  id          serial PRIMARY KEY,
  product_id  integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('image','video')),
  url         text NOT NULL,
  position    integer NOT NULL DEFAULT 1,
  alt         text NOT NULL DEFAULT '',
  UNIQUE (product_id, kind, position)
);

-- Editorial archive (iconic looks): reference only, not purchasable
CREATE TABLE IF NOT EXISTS lookbook (
  id        serial PRIMARY KEY,
  record_id text NOT NULL UNIQUE,
  title     text NOT NULL,
  designer  text NOT NULL,
  category  text NOT NULL,
  gender    text NOT NULL DEFAULT '',
  year      integer,
  note      text NOT NULL DEFAULT '',
  source    text NOT NULL DEFAULT '',
  link      text NOT NULL DEFAULT ''
);

-- D3: Shopping Cart
CREATE TABLE IF NOT EXISTS cart_items (
  id         serial PRIMARY KEY,
  owner_key  text NOT NULL,                 -- 'u:<uuid>' or 'a:<session-cart-id>'
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qty        integer NOT NULL CHECK (qty BETWEEN 1 AND 10),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_key, product_id)
);
CREATE INDEX IF NOT EXISTS cart_owner_idx ON cart_items (owner_key);

-- D4: Orders & Payments
CREATE TABLE IF NOT EXISTS orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no             text NOT NULL UNIQUE,
  user_id              uuid NOT NULL REFERENCES users(id),
  status               text NOT NULL DEFAULT 'pending_payment'
                       CHECK (status IN ('pending_payment','paid','processing','shipped','delivered','cancelled')),
  subtotal             integer NOT NULL,
  discount             integer NOT NULL DEFAULT 0,
  shipping             integer NOT NULL DEFAULT 0,
  total                integer NOT NULL,
  coupon               text,
  payment_provider     text NOT NULL DEFAULT 'mock',
  provider_order_id    text,
  provider_payment_id  text,
  ship_to              jsonb NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL DEFAULT now(),
  paid_at              timestamptz
);
CREATE INDEX IF NOT EXISTS product_media_prod_kind_pos_idx ON product_media (product_id, kind, position);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_provider_idx ON orders (provider_order_id) WHERE provider_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  id         serial PRIMARY KEY,
  order_id   uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id integer REFERENCES products(id) ON DELETE SET NULL,
  name       text NOT NULL,
  brand      text NOT NULL,
  price_inr  integer NOT NULL,
  qty        integer NOT NULL
);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items (order_id);

-- Email Notification Service outbox
CREATE TABLE IF NOT EXISTS email_outbox (
  id         serial PRIMARY KEY,
  to_email   text NOT NULL,
  subject    text NOT NULL,
  body       text NOT NULL,
  kind       text NOT NULL,
  status     text NOT NULL DEFAULT 'queued',
  error      text,
  send_after timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz
);
ALTER TABLE email_outbox ADD COLUMN IF NOT EXISTS send_after timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS email_outbox_due_idx ON email_outbox (status, send_after) WHERE status = 'queued';

-- ---- Admin dashboard additions (idempotent) ----
ALTER TABLE products ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS sizes text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS material text NOT NULL DEFAULT '';
-- the original 199..499 price band is lifted so admins can list any dress price
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_price_inr_check;
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_price_inr_range;
ALTER TABLE products ADD CONSTRAINT products_price_inr_range CHECK (price_inr BETWEEN 1 AND 1000000);

-- ---- CSV catalog metrics & reward coupons (idempotent) ----
ALTER TABLE products ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS rating numeric(3,1);
ALTER TABLE products ADD COLUMN IF NOT EXISTS review_count integer NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS units_sold_est integer NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS likes integer NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS social_mentions_30d integer NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_site text NOT NULL DEFAULT '';

ALTER TABLE orders ADD COLUMN IF NOT EXISTS flat_discount integer NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_discount integer NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS geo_verified boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS user_coupons (
  id           bigserial PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id     uuid REFERENCES orders(id) ON DELETE SET NULL,
  code         text NOT NULL UNIQUE,
  discount_rs  integer NOT NULL CHECK (discount_rs BETWEEN 1 AND 50),
  discount_pct integer NOT NULL CHECK (discount_pct BETWEEN 1 AND 100),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','used','expired')),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_coupons_user_idx ON user_coupons (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS user_coupons_order_idx ON user_coupons (order_id) WHERE order_id IS NOT NULL;

-- Allow permanent product deletion from admin dashboard while preserving order_items snapshot history
ALTER TABLE order_items ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_product_id_fkey;
ALTER TABLE order_items ADD CONSTRAINT order_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;

-- images uploaded from the admin dashboard (served at /media/u/<id>)
CREATE TABLE IF NOT EXISTS product_images (
  id         serial PRIMARY KEY,
  mime       text NOT NULL,
  data       bytea NOT NULL,
  bytes      integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- D5: User Wishlist / Saved Favorites (Zara / H&M Save for Later)
CREATE TABLE IF NOT EXISTS wishlist_items (
  id         serial PRIMARY KEY,
  owner_key  text NOT NULL,
  product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_key, product_id)
);
CREATE INDEX IF NOT EXISTS wishlist_owner_idx ON wishlist_items (owner_key, created_at DESC);

-- Password login, manual user signup (username/phone) & 6-digit email OTP reset for signed-up users
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (lower(username)) WHERE username IS NOT NULL AND username <> '';

CREATE TABLE IF NOT EXISTS password_otps (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email      text NOT NULL,
  code_hash  text NOT NULL,
  attempts   integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_otps_email_idx ON password_otps (email, created_at DESC);
