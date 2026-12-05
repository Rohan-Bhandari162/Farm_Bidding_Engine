CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(255) NOT NULL UNIQUE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('FARMER', 'RESTAURANT')),
  password VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auctions (
  id BIGSERIAL PRIMARY KEY,
  farmer_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  item_name VARCHAR(255) NOT NULL CHECK (length(trim(item_name)) > 0),
  quantity VARCHAR(100) NOT NULL CHECK (length(trim(quantity)) > 0),
  starting_price NUMERIC(12, 2) NOT NULL CHECK (starting_price > 0),
  end_time TIMESTAMPTZ NOT NULL,
  current_highest_bid NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (current_highest_bid >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bids (
  id BIGSERIAL PRIMARY KEY,
  auction_id BIGINT NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  restaurant_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  bid_amount NUMERIC(12, 2) NOT NULL CHECK (bid_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auctions_farmer_id ON auctions(farmer_id);
CREATE INDEX IF NOT EXISTS idx_auctions_end_time ON auctions(end_time);
CREATE INDEX IF NOT EXISTS idx_bids_auction_amount
  ON bids(auction_id, bid_amount DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bids_restaurant_id ON bids(restaurant_id);
