-- 잠실 레이크팰리스 매매 실거래
CREATE TABLE IF NOT EXISTS trades (
  ym          TEXT    NOT NULL,          -- 계약년월 YYYYMM (API 조회 단위)
  seq         INTEGER NOT NULL,          -- 같은 달 안에서의 순번
  deal_date   TEXT    NOT NULL,          -- 계약일 YYYY-MM-DD
  apt_name    TEXT    NOT NULL,
  umd_name    TEXT,
  apt_dong    TEXT,
  area        REAL    NOT NULL,          -- 전용면적 ㎡
  floor       INTEGER,
  price       INTEGER NOT NULL,          -- 거래금액 만원
  cancelled   INTEGER NOT NULL DEFAULT 0,-- 해제 여부 1/0
  cancel_date TEXT,
  deal_kind   TEXT,                      -- 중개/직거래
  updated_at  TEXT    NOT NULL,
  PRIMARY KEY (ym, seq)
);
CREATE INDEX IF NOT EXISTS trades_date ON trades (deal_date);
CREATE INDEX IF NOT EXISTS trades_area_date ON trades (area, deal_date);

-- 마지막 갱신 기록
CREATE TABLE IF NOT EXISTS refresh_log (
  ran_at  TEXT PRIMARY KEY,
  months  TEXT NOT NULL,
  rows    INTEGER NOT NULL,
  note    TEXT
);
