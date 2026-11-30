ALTER TABLE admins
    ADD COLUMN email_status ENUM('pending', 'sending', 'sent')
    NOT NULL DEFAULT 'pending';
