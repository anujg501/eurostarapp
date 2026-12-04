-- One-time data update approved by the owner (4 Dec 2026): corrected duty
-- timings from the staff timing sheet, and off-site staff settings.
-- Matches by staff code only; does nothing if a code does not exist.
UPDATE "HrEmployee" SET "dutyIn" = '11:00', "dutyOut" = '20:00', "updatedAt" = NOW() WHERE "code" = 'E002';
UPDATE "HrEmployee" SET "dutyIn" = '10:30', "dutyOut" = '20:30', "updatedAt" = NOW() WHERE "code" = 'E006';
UPDATE "HrEmployee" SET "dutyIn" = '11:00', "dutyOut" = '20:00', "updatedAt" = NOW() WHERE "code" = 'E008';
UPDATE "HrEmployee" SET "dutyIn" = '11:00', "dutyOut" = '20:30', "updatedAt" = NOW() WHERE "code" = 'E009';
UPDATE "HrEmployee" SET "dutyIn" = '10:30', "dutyOut" = '20:30', "updatedAt" = NOW() WHERE "code" = 'E010';
UPDATE "HrEmployee" SET "dutyIn" = '11:00', "dutyOut" = '20:00', "updatedAt" = NOW() WHERE "code" = 'E011';
-- Off-site staff: no late/early cut (E006, E010, E028); one punch = full day (E006, E010, E011, E028)
UPDATE "HrEmployee" SET "penaltyExempt" = true, "updatedAt" = NOW() WHERE "code" IN ('E006', 'E010', 'E028');
UPDATE "HrEmployee" SET "singlePunchOk" = true, "updatedAt" = NOW() WHERE "code" IN ('E006', 'E010', 'E011', 'E028');
UPDATE "HrEmployee" SET "alias" = 'Suraj', "updatedAt" = NOW() WHERE "code" = 'E011' AND ("alias" IS NULL OR "alias" = '');
