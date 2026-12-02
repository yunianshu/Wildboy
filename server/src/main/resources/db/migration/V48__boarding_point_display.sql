ALTER TABLE activity_boarding_point ADD COLUMN remark VARCHAR(200);

CREATE TABLE activity_boarding_point_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  primary_field VARCHAR(20) NOT NULL CHECK (primary_field IN ('REMARK', 'LOCATION', 'ADDRESS'))
);

INSERT INTO activity_boarding_point_settings (id, primary_field) VALUES (1, 'REMARK');
