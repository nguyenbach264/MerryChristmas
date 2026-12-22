-- Auto-initialized by MySQL container on first startup
CREATE DATABASE IF NOT EXISTS christmas
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE christmas;

CREATE TABLE IF NOT EXISTS card_content (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  special_gift TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  friend_gift TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  happiness_gift TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  success_gift TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  peace_gift TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS supervisor (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  access_time DATETIME
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
