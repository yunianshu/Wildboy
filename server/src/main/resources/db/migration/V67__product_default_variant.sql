-- NULL keeps the legacy rule; an empty name disables preselection for multi-option products.
ALTER TABLE product ADD COLUMN default_variant varchar(40);
