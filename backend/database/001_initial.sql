-- MiTaller destination schema. Run only against a NEW, empty test database first.
-- All timestamps are UTC. IDs are preserved from PostgreSQL; new IDs are generated in PHP.
CREATE TABLE users (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NULL,
  status ENUM('pending_reset','active','disabled') NOT NULL DEFAULT 'pending_reset',
  created_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE workshops (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  name TEXT NOT NULL, legal_name TEXT NULL, tax_id TEXT NULL, phone TEXT NULL,
  whatsapp TEXT NULL, email TEXT NULL, address TEXT NULL, logo_path TEXT NULL,
  created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6),
  FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE user_profiles (
  user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  display_name TEXT NULL, phone TEXT NULL,
  created_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE workshop_members (
  workshop_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  role ENUM('owner','admin','staff') NOT NULL,
  PRIMARY KEY (workshop_id,user_id), KEY members_by_user (user_id,workshop_id),
  FOREIGN KEY (workshop_id) REFERENCES workshops(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE jobs (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  workshop_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  local_id VARCHAR(255) COLLATE utf8mb4_bin NULL,
  job_number TEXT NULL, customer_name TEXT NULL, vehicle_plate TEXT NULL,
  status ENUM('Borrador','Enviado','Aprobado','Rechazado') NOT NULL DEFAULT 'Borrador',
  payload JSON NOT NULL, revision INT NOT NULL DEFAULT 1,
  created_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY jobs_local (workshop_id,local_id),
  KEY jobs_updated (workshop_id,updated_at,id),
  CHECK (revision >= 1),
  FOREIGN KEY (workshop_id) REFERENCES workshops(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_items (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  workshop_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  name TEXT NOT NULL, category TEXT NOT NULL, brand TEXT NULL, sku TEXT NULL,
  description TEXT NULL, quantity DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit TEXT NOT NULL, location TEXT NULL, purchase_price DECIMAL(14,2) NULL,
  sale_price DECIMAL(14,2) NULL, minimum_quantity DECIMAL(14,3) NULL DEFAULT 0,
  notes TEXT NULL, archived_at DATETIME(6) NULL,
  created_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY stock_tenant (id,workshop_id), KEY stock_active (workshop_id,archived_at,id),
  CHECK (quantity >= 0), CHECK (purchase_price >= 0), CHECK (sale_price >= 0),
  FOREIGN KEY (workshop_id) REFERENCES workshops(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE part_compatibility (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  stock_item_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  workshop_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vehicle_make TEXT NOT NULL, vehicle_model TEXT NOT NULL, year_from INT NULL,
  year_to INT NULL, version TEXT NULL, position TEXT NULL,
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to),
  FOREIGN KEY (stock_item_id,workshop_id) REFERENCES stock_items(id,workshop_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_movements (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  stock_item_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  workshop_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  quantity_change DECIMAL(14,3) NOT NULL, reason TEXT NOT NULL,
  created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(6) NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY movements_recent (workshop_id,created_at,id),
  CHECK (quantity_change <> 0),
  FOREIGN KEY (created_by) REFERENCES users(id),
  FOREIGN KEY (stock_item_id,workshop_id) REFERENCES stock_items(id,workshop_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Metadata only; actual files must be kept outside public web access.
CREATE TABLE storage_manifest (
  bucket VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  object_path VARCHAR(700) COLLATE utf8mb4_bin NOT NULL,
  workshop_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  content_type VARCHAR(255) NULL, bytes BIGINT UNSIGNED NULL,
  sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (bucket,object_path),
  FOREIGN KEY (workshop_id) REFERENCES workshops(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
