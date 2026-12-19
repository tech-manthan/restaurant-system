-- Second security review.
-- each login try gets its own row id, so a refused try can be taken back off
ALTER TABLE login_failures ADD COLUMN id bigserial;
