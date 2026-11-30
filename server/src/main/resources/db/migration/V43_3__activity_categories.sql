CREATE TABLE activity_category (
    id VARCHAR(36) PRIMARY KEY,
    name VARCHAR(40) NOT NULL CHECK (length(trim(name)) > 0),
    sort_order INTEGER NOT NULL CHECK (sort_order BETWEEN 0 AND 9999),
    version BIGINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX uq_activity_category_name ON activity_category (lower(name));
INSERT INTO activity_category(id,name,sort_order) VALUES
    ('WEEKLY','户外活动',10), ('DOMESTIC','户外旅行',20),
    ('HOLIDAY','重装露营',30), ('LEISURE','休闲活动',40);
ALTER TABLE activity ADD COLUMN category_id VARCHAR(36) REFERENCES activity_category(id);
CREATE INDEX idx_activity_effective_category ON activity ((COALESCE(category_id,category)));
