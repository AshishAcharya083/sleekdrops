-- PunterGang's advertising contact moves from the personal address 030 seeded
-- to contact@puntergang.com, the address the boot seed now writes.
--
-- Only a row still holding exactly 030's seeded address changes: an address an
-- operator saved in the admin panel, or cleared, is kept, and open_spaces is
-- never touched. Running it again finds nothing to change.
UPDATE site_advertising
SET contact_email = 'contact@puntergang.com'
WHERE platform_id = 'peakodds' AND contact_email = 'imashish083@gmail.com';
