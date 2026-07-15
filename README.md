# schema-guard

[![Node](https://img.shields.io/badge/node-%3E%3D18-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](#)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](#)
[![CI Ready](https://img.shields.io/badge/CI%2FCD-ready-orange)](#)

**A zero-dependency CLI that catches breaking changes between your SQL schema and your OpenAPI spec — before they hit production.**

`schema-guard` parses your `CREATE TABLE` DDL and your OpenAPI 3.0 `components.schemas`, matches models to tables, and fails your CI pipeline the moment they drift apart.

---

## Why

APIs and databases drift. A field gets added to the OpenAPI spec during a sprint, but the migration never lands. Or a column gets renamed in SQL and nobody updates the contract. `schema-guard` is a fast, dependency-free sanity check you can drop into any CI/CD pipeline to catch that drift automatically.

## Features

- **Zero external dependencies** — pure Node.js built-ins (`fs`, `path`). No `npm install` supply-chain risk.
- **Lightweight SQL DDL parser** — extracts tables, columns, and types from `CREATE TABLE` statements (comment-aware, handles nested parens like `DECIMAL(10,2)`).
- **OpenAPI 3.0 parser** — reads `components.schemas` and their `properties`.
- **Smart model-to-table matching** — automatically maps `User` → `users`, `Category` → `categories`, `OrderItem` → `order_items`, etc.
- **Type compatibility checks** — maps SQL types (`VARCHAR`, `INT`, `DECIMAL`, `BOOLEAN`, ...) to their OpenAPI equivalents (`string`, `integer`/`number`, `boolean`, ...).
- **CI/CD-friendly exit codes** — `0` on success, `1` on any mismatch or error.
- **Color-coded terminal output** — readable at a glance, plain ANSI codes (no extra deps).

## Quick Start

```bash
# Clone or copy this repo, then:
npm install    # no-op — zero dependencies, but keeps npm scripts happy

# Run against the bundled samples
node index.js --schema samples/schema.sql --openapi samples/openapi.json

# Or install it as a global/linked CLI
npm link
schema-guard --schema path/to/schema.sql --openapi path/to/openapi.json
```

### CI/CD usage

```yaml
# .github/workflows/schema-check.yml
- name: Validate schema against OpenAPI contract
  run: node index.js --schema db/schema.sql --openapi api/openapi.json
```

Because `schema-guard` exits with code `1` on any mismatch, the pipeline step fails automatically — no extra scripting required.

## CLI Reference

```
schema-guard --schema <path_to_sql> --openapi <path_to_openapi_json>

Options:
  --schema   <path>   Path to the SQL DDL file (required)
  --openapi  <path>   Path to the OpenAPI 3.0 JSON file (required)
  --help              Show usage help
```

## Example Output

Running against the bundled `samples/` (which contains an intentional mismatch — `users.last_login_at` exists in the OpenAPI spec but not in the SQL table):

```
schema-guard — validation report

  ✔ Product ↔ products
  ⚠ User ↔ users
      ✖ missing column last_login_at (present in OpenAPI, absent in SQL)

✖ Failed: found 1 issue(s) between SQL schema and OpenAPI spec.
```

Exit code: `1`

Once the SQL schema is fixed to include the missing column:

```
schema-guard — validation report

  ✔ User ↔ users
  ✔ Product ↔ products

✔ Success: SQL schema and OpenAPI spec are aligned.
```

Exit code: `0`

## How it works

1. **Parse SQL** — regex-based extraction of `CREATE TABLE` blocks, splitting column definitions on top-level commas (parenthesis-aware) and filtering out table-level constraints (`PRIMARY KEY`, `FOREIGN KEY`, `UNIQUE`, etc.).
2. **Parse OpenAPI** — reads `components.schemas.<Model>.properties` from the spec JSON.
3. **Match models to tables** — tries exact, plural, and snake_case variants of each schema name (`User` → `user`, `users`; `OrderItem` → `orderitem`, `order_item`, `order_items`).
4. **Compare fields** — every OpenAPI property must exist as a SQL column, and its OpenAPI type must be compatible with the SQL column's type.
5. **Report & exit** — prints a color-coded report and exits `1` if any schema is unmapped, any column is missing, or any type is incompatible.

## Type Mapping Reference

| SQL Type | Compatible OpenAPI Types |
|---|---|
| `VARCHAR`, `CHAR`, `TEXT`, `ENUM`, `UUID`, `DATE`, `DATETIME`, `TIMESTAMP`, `TIME` | `string` |
| `INT`, `INTEGER`, `SMALLINT`, `BIGINT` | `integer`, `number` |
| `TINYINT` | `integer`, `number`, `boolean` |
| `DECIMAL`, `NUMERIC`, `FLOAT`, `DOUBLE`, `REAL` | `number` |
| `BOOLEAN`, `BOOL` | `boolean` |
| `JSON` | `object`, `array` |

## Project Structure

```
schema-guard/
├── index.js              # CLI entry point + all core logic
├── package.json
├── samples/
│   ├── schema.sql         # Sample DDL (contains an intentional mismatch)
│   └── openapi.json       # Sample OpenAPI 3.0 spec
└── README.md
```

## Limitations

- Regex-based SQL parsing targets common MySQL/PostgreSQL-style `CREATE TABLE` DDL — highly exotic or vendor-specific syntax may not parse correctly.
- Does not currently resolve `$ref` schemas recursively (treated as generic `object` properties).
- Does not detect *extra* SQL columns that are absent from the OpenAPI spec (by design — additive DB columns aren't breaking changes for API consumers).

## License

MIT
