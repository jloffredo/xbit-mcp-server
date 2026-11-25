#!/bin/bash
# Runs once, when the MySQL data volume is first initialized. Creates the two
# least-privilege users from README "Database setup":
#   vault_migrate: schema changes (db:migrate) only
#   vault_app:     row reads and writes (the server, purge, rekey) only
#
# Keep this file executable: the MySQL entrypoint *sources* non-executable
# init scripts, and shell options set here would then leak into it.

: "${VAULT_MIGRATE_DB_PASSWORD:?}" "${VAULT_APP_DB_PASSWORD:?}" "${MYSQL_DATABASE:?}"

mysql --protocol=socket -uroot -p"${MYSQL_ROOT_PASSWORD}" <<SQL
CREATE USER 'vault_migrate'@'%' IDENTIFIED BY '${VAULT_MIGRATE_DB_PASSWORD}' REQUIRE SSL;
GRANT CREATE, ALTER, INDEX, SELECT, INSERT ON \`${MYSQL_DATABASE}\`.* TO 'vault_migrate'@'%';

CREATE USER 'vault_app'@'%' IDENTIFIED BY '${VAULT_APP_DB_PASSWORD}' REQUIRE SSL;
GRANT SELECT, INSERT, UPDATE, DELETE ON \`${MYSQL_DATABASE}\`.* TO 'vault_app'@'%';
SQL
echo "Created vault_migrate and vault_app"
