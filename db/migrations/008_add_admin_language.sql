ALTER TABLE admins
    ADD COLUMN language varchar(50)
    CHARACTER SET utf8mb4
    COLLATE utf8mb4_unicode_ci
    NOT NULL DEFAULT 'English'
    AFTER country_code;
