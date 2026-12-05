-- One-time data update approved by the owner (5 Dec 2026): eSSL machine User IDs
-- (matched from the November eSSL report) and joining date for December joiners.
-- Matches by staff code; only fills an empty machine ID.
UPDATE "HrEmployee" AS e SET "machinePin" = v.pin, "updatedAt" = NOW()
FROM (VALUES
  ('E002','A104'),('E003','D101'),('E004','G101'),('E005','H101'),('E006','J101'),
  ('E007','K103'),('E008','K101'),('E009','K105'),('E011','O101'),('E012','P102'),
  ('E013','P101'),('E014','R101'),('E015','S101'),('E016','S118'),('E018','S104'),
  ('E019','S119'),('E020','S106'),('E021','S113'),('E022','S107'),('E023','S109'),
  ('E024','S110'),('E026','S111'),('E027','T101'),('E030','M109')
) AS v(code, pin)
WHERE e."code" = v.code AND (e."machinePin" IS NULL OR e."machinePin" = '');
UPDATE "HrEmployee" SET "joinedOn" = '2026-12-01', "updatedAt" = NOW()
WHERE "code" IN ('E031','E032','E033','E034') AND "joinedOn" IS NULL;
