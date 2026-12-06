-- 活动详情页「已报名同行伙伴」每行显示的头像数，由后台基础配置维护。
CREATE TABLE attendee_display_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  avatars_per_row INTEGER NOT NULL CHECK (avatars_per_row BETWEEN 4 AND 12)
);

INSERT INTO attendee_display_settings (id, avatars_per_row) VALUES (1, 8);
