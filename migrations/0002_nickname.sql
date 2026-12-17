-- Optional nickname shown to the crew (tiles, grid, WhatsApp summary). Full name stays for admins.
ALTER TABLE users ADD COLUMN nickname TEXT;
