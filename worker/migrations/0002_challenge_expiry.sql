-- Expired sign-in attempts are cleared on every new one, so finding them should be quick.
CREATE INDEX challenges_expiry ON challenges(expires_at);
