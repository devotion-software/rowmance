-- Optional shell commands run before connecting (e.g. start a VPN or
-- port-forward) and after disconnecting (e.g. stop it again).
ALTER TABLE connection_profiles ADD COLUMN before_connect_command TEXT;
ALTER TABLE connection_profiles ADD COLUMN after_disconnect_command TEXT;
