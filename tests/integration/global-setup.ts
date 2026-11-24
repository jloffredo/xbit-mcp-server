import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";
import {
  applyMigrations,
  DEFAULT_MIGRATIONS_DIR,
} from "../../src/vault/migrations.js";
import { createMigrationConnection } from "../../src/vault/mysql-connect.js";

const run = promisify(execFile);

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const certDir = join(root, "tests", "integration", ".certs");
const composeArgs = ["compose", "-f", join(root, "compose.test.yaml")];

// Values tests read with inject(). Test-only credentials, mirrored from compose.test.yaml.
declare module "vitest" {
  export interface ProvidedContext {
    vaultTestDbUrl: string;
    /** Root on the TLS server, for tests that create throwaway databases. */
    vaultTestRootUrl: string;
    vaultTestNoTlsDbUrl: string;
    vaultTestCaPath: string;
    vaultTestOtherCaPath: string;
  }
}

export default async function setup(project: TestProject) {
  await generateCerts();
  await docker("up", "-d", "--wait", "--wait-timeout", "180");

  const tlsPort = await hostPort("mysql");
  const noTlsPort = await hostPort("mysql-notls");
  const creds = "vault:vault-test-only";
  project.provide(
    "vaultTestDbUrl",
    `mysql://${creds}@127.0.0.1:${tlsPort}/xbit_vault_test`,
  );
  project.provide(
    "vaultTestNoTlsDbUrl",
    `mysql://${creds}@127.0.0.1:${noTlsPort}/xbit_vault_test`,
  );
  project.provide(
    "vaultTestRootUrl",
    `mysql://root:root-test-only@127.0.0.1:${tlsPort}/`,
  );
  project.provide("vaultTestCaPath", join(certDir, "ca.pem"));

  // Migrate the shared database as the restricted `vault` user, through the
  // same code path as `npm run db:migrate`.
  const conn = await createMigrationConnection({
    host: "127.0.0.1",
    port: tlsPort,
    user: "vault",
    password: "vault-test-only",
    database: "xbit_vault_test",
    tls: { mode: "required", ca: await readFile(join(certDir, "ca.pem")) },
    poolSize: 1,
  });
  try {
    await applyMigrations(conn, DEFAULT_MIGRATIONS_DIR);
  } finally {
    await conn.end();
  }
  project.provide("vaultTestOtherCaPath", join(certDir, "other-ca.pem"));

  return async () => {
    await docker("down", "-v", "--remove-orphans");
  };
}

async function docker(...args: string[]) {
  return run("docker", [...composeArgs, ...args], { cwd: root });
}

async function hostPort(service: string): Promise<number> {
  const { stdout } = await docker("port", service, "3306");
  const port = Number(stdout.trim().split(":").pop());
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Could not determine host port for ${service}`);
  }
  return port;
}

/**
 * A throwaway CA, a server cert for localhost/127.0.0.1 signed by it, and an
 * unrelated second CA for the "wrong CA" test. Regenerated on every run.
 */
async function generateCerts() {
  await rm(certDir, { recursive: true, force: true });
  await mkdir(certDir, { recursive: true });
  const at = (f: string) => join(certDir, f);
  const openssl = (...args: string[]) => run("openssl", args, { cwd: certDir });

  for (const name of ["ca", "other-ca"]) {
    await openssl(
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      `/CN=xbit vault test ${name}`,
      "-keyout",
      at(`${name}-key.pem`),
      "-out",
      at(`${name}.pem`),
    );
  }

  await openssl(
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=localhost",
    "-keyout",
    at("server-key.pem"),
    "-out",
    at("server.csr"),
  );
  await writeFile(
    at("server.ext"),
    "subjectAltName=DNS:localhost,IP:127.0.0.1\n",
  );
  await openssl(
    "x509",
    "-req",
    "-days",
    "2",
    "-in",
    at("server.csr"),
    "-CA",
    at("ca.pem"),
    "-CAkey",
    at("ca-key.pem"),
    "-CAcreateserial",
    "-extfile",
    at("server.ext"),
    "-out",
    at("server-cert.pem"),
  );

  // The mysqld user inside the container is not the host user. These are
  // throwaway test keys in a gitignored directory, so world-readable is fine.
  await chmod(certDir, 0o755);
  for (const f of ["ca.pem", "server-cert.pem", "server-key.pem"]) {
    await chmod(at(f), 0o644);
  }
}
