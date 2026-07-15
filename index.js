#!/usr/bin/env node

/**
 * schema-guard
 * Validates that a SQL DDL schema aligns with an OpenAPI 3.0 spec.
 * Zero external dependencies — built-in Node.js modules only.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ---------------------------------------------------------------------------
// ANSI color helpers (no chalk/kleur — keeps the dependency tree at zero)
// ---------------------------------------------------------------------------
const color = {
  reset: '\x1b[0m',
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  blue: (s) => `\x1b[34m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
  boldWhite: (s) => `\x1b[1m\x1b[37m${s}\x1b[0m`,
};

// ---------------------------------------------------------------------------
// 1. CLI argument parser
// ---------------------------------------------------------------------------

/**
 * Parses `--flag value` style arguments from argv.
 * Supports `--flag=value` and `--flag value` forms.
 */
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;

    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      const value = token.slice(eqIndex + 1);
      args[key] = value;
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function printUsage() {
  console.log(`
${color.bold('schema-guard')} — validate SQL schema against an OpenAPI spec

${color.bold('Usage:')}
  schema-guard --schema <path_to_sql> --openapi <path_to_openapi_json>

${color.bold('Options:')}
  --schema   <path>   Path to the SQL DDL file (required)
  --openapi  <path>   Path to the OpenAPI 3.0 JSON file (required)
  --help              Show this help message
`);
}

// ---------------------------------------------------------------------------
// 2. SQL Parser — lightweight regex-based CREATE TABLE extractor
// ---------------------------------------------------------------------------

/**
 * Parses `CREATE TABLE` statements out of raw SQL text.
 * Returns a Map<tableName, Map<columnName, sqlType>>.
 *
 * This is intentionally regex-based rather than a full SQL AST parser:
 * schema-guard targets typical CI DDL dumps (MySQL/Postgres flavored),
 * not arbitrary hand-written SQL with exotic syntax.
 */
function parseSqlSchema(sql) {
  const tables = new Map();

  // Strip single-line (--) and block (/* */) comments before parsing.
  const cleanedSql = sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  // Match: CREATE TABLE [IF NOT EXISTS] `name`/"name"/name ( ...body... );
  const createTableRegex =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?(\w+)[`"\]]?\s*\(([\s\S]*?)\)\s*(?:ENGINE|;)/gi;

  let match;
  while ((match = createTableRegex.exec(cleanedSql)) !== null) {
    const tableName = match[1].toLowerCase();
    const body = match[2];
    const columns = parseColumnsFromBody(body);
    tables.set(tableName, columns);
  }

  return tables;
}

/**
 * Splits a CREATE TABLE body into top-level comma-separated definitions
 * (respecting nested parentheses like VARCHAR(255) or DECIMAL(10,2)),
 * then extracts column name + type from each column definition line.
 */
function parseColumnsFromBody(body) {
  const columns = new Map();
  const lines = splitTopLevel(body);

  // Keywords that indicate a table-level constraint rather than a column.
  const constraintKeywords = new Set([
    'PRIMARY',
    'FOREIGN',
    'UNIQUE',
    'CONSTRAINT',
    'KEY',
    'INDEX',
    'CHECK',
  ]);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const firstWord = line.split(/\s+/)[0].replace(/[`"[\]]/g, '').toUpperCase();
    if (constraintKeywords.has(firstWord)) continue;

    // Column definition pattern: `name` TYPE(args) ...rest
    const columnMatch = line.match(/^[`"[]?(\w+)[`"\]]?\s+([A-Za-z][\w]*)\s*(\([^)]*\))?/);
    if (!columnMatch) continue;

    const columnName = columnMatch[1].toLowerCase();
    const columnType = columnMatch[2].toUpperCase();
    columns.set(columnName, columnType);
  }

  return columns;
}

/** Splits a comma-separated string on top-level commas only (ignores commas inside parens). */
function splitTopLevel(str) {
  const parts = [];
  let depth = 0;
  let current = '';

  for (const char of str) {
    if (char === '(') depth++;
    if (char === ')') depth--;

    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current);

  return parts;
}

// ---------------------------------------------------------------------------
// 3. OpenAPI Parser
// ---------------------------------------------------------------------------

/**
 * Extracts `components.schemas` from a parsed OpenAPI JSON document.
 * Returns a Map<schemaName, Map<propertyName, openApiType>>.
 */
function parseOpenApiSchemas(openApiDoc) {
  const schemas = new Map();
  const rawSchemas = openApiDoc?.components?.schemas;

  if (!rawSchemas || typeof rawSchemas !== 'object') {
    return schemas;
  }

  for (const [schemaName, schemaDef] of Object.entries(rawSchemas)) {
    const properties = new Map();
    const rawProps = schemaDef?.properties;

    if (rawProps && typeof rawProps === 'object') {
      for (const [propName, propDef] of Object.entries(rawProps)) {
        // Resolve $ref properties to a generic "object" type; otherwise use `type`.
        const type = propDef?.type || (propDef?.$ref ? 'object' : 'unknown');
        properties.set(propName.toLowerCase(), type);
      }
    }

    schemas.set(schemaName, properties);
  }

  return schemas;
}

// ---------------------------------------------------------------------------
// 4. Smart Matcher
// ---------------------------------------------------------------------------

/** Naively pluralizes a lowercase noun (users, products, categories, boxes). */
function pluralize(word) {
  if (/(s|x|z|ch|sh)$/i.test(word)) return `${word}es`;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

/**
 * Maps an OpenAPI schema name (e.g. "User") to the most likely SQL table
 * name, trying exact, plural, and snake_case variants.
 */
function resolveTableNameCandidates(schemaName) {
  const lower = schemaName.toLowerCase();
  const snakeCase = lower.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const candidates = new Set([
    lower,
    pluralize(lower),
    snakeCase,
    pluralize(snakeCase),
  ]);
  return [...candidates];
}

/**
 * Maps SQL column types to their OpenAPI equivalent(s) for compatibility
 * checking. A SQL type may be compatible with more than one OpenAPI type
 * (e.g. INT satisfies both "integer" and "number").
 */
const SQL_TO_OPENAPI_TYPE_MAP = {
  VARCHAR: ['string'],
  CHAR: ['string'],
  TEXT: ['string'],
  ENUM: ['string'],
  UUID: ['string'],
  DATE: ['string'],
  DATETIME: ['string'],
  TIMESTAMP: ['string'],
  TIME: ['string'],
  JSON: ['object', 'array'],
  INT: ['integer', 'number'],
  INTEGER: ['integer', 'number'],
  SMALLINT: ['integer', 'number'],
  BIGINT: ['integer', 'number'],
  TINYINT: ['integer', 'number', 'boolean'],
  DECIMAL: ['number'],
  NUMERIC: ['number'],
  FLOAT: ['number'],
  DOUBLE: ['number'],
  REAL: ['number'],
  BOOLEAN: ['boolean'],
  BOOL: ['boolean'],
};

/** Returns true if a SQL type is compatible with a given OpenAPI type. */
function isTypeCompatible(sqlType, openApiType) {
  const compatibleTypes = SQL_TO_OPENAPI_TYPE_MAP[sqlType];
  if (!compatibleTypes) return true; // Unknown SQL type: don't false-flag it.
  return compatibleTypes.includes(openApiType);
}

/**
 * Compares SQL tables against OpenAPI schemas and produces a structured
 * report of mismatches: unmapped schemas, missing columns, and type
 * mismatches.
 */
function compareSchemas(sqlTables, openApiSchemas) {
  const report = {
    matchedModels: [],
    unmappedSchemas: [],
    tableIssues: [], // { schemaName, tableName, missingColumns: [], typeMismatches: [] }
  };

  for (const [schemaName, properties] of openApiSchemas) {
    const candidates = resolveTableNameCandidates(schemaName);
    const tableName = candidates.find((c) => sqlTables.has(c));

    if (!tableName) {
      report.unmappedSchemas.push({ schemaName, candidates });
      continue;
    }

    const columns = sqlTables.get(tableName);
    const missingColumns = [];
    const typeMismatches = [];

    for (const [propName, propType] of properties) {
      if (!columns.has(propName)) {
        missingColumns.push(propName);
        continue;
      }

      const sqlType = columns.get(propName);
      if (!isTypeCompatible(sqlType, propType)) {
        typeMismatches.push({ column: propName, sqlType, expectedOpenApiType: propType });
      }
    }

    if (missingColumns.length === 0 && typeMismatches.length === 0) {
      report.matchedModels.push({ schemaName, tableName });
    } else {
      report.tableIssues.push({ schemaName, tableName, missingColumns, typeMismatches });
    }
  }

  return report;
}

// ---------------------------------------------------------------------------
// 5. Console output
// ---------------------------------------------------------------------------

function printReport(report) {
  console.log(`\n${color.bold(color.cyan('schema-guard'))} ${color.gray('— validation report')}\n`);

  for (const { schemaName, tableName } of report.matchedModels) {
    console.log(`  ${color.green('✔')} ${color.bold(schemaName)} ${color.gray('↔')} ${tableName}`);
  }

  for (const { schemaName, candidates } of report.unmappedSchemas) {
    console.log(`  ${color.red('✖')} ${color.bold(schemaName)} ${color.red('has no matching SQL table')}`);
    console.log(`      ${color.gray(`tried: ${candidates.join(', ')}`)}`);
  }

  for (const { schemaName, tableName, missingColumns, typeMismatches } of report.tableIssues) {
    console.log(`  ${color.yellow('⚠')} ${color.bold(schemaName)} ${color.gray('↔')} ${tableName}`);

    for (const col of missingColumns) {
      console.log(
        `      ${color.red('✖')} missing column ${color.bold(col)} ${color.gray('(present in OpenAPI, absent in SQL)')}`
      );
    }

    for (const { column, sqlType, expectedOpenApiType } of typeMismatches) {
      console.log(
        `      ${color.yellow('⚠')} type mismatch on ${color.bold(column)}: SQL ${color.cyan(sqlType)} ` +
          `${color.gray('vs OpenAPI')} ${color.cyan(expectedOpenApiType)}`
      );
    }
  }

  const totalIssues =
    report.unmappedSchemas.length +
    report.tableIssues.reduce((sum, t) => sum + t.missingColumns.length + t.typeMismatches.length, 0);

  console.log('');
  if (totalIssues === 0) {
    console.log(`${color.green(color.bold('✔ Success:'))} SQL schema and OpenAPI spec are aligned.\n`);
  } else {
    console.log(
      `${color.red(color.bold('✖ Failed:'))} found ${color.bold(totalIssues)} issue(s) between SQL schema and OpenAPI spec.\n`
    );
  }

  return totalIssues;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || (!args.schema && !args.openapi)) {
    printUsage();
    process.exit(args.help ? 0 : 1);
  }

  if (!args.schema || !args.openapi) {
    console.error(color.red('✖ Error: both --schema and --openapi are required.'));
    printUsage();
    process.exit(1);
  }

  const schemaPath = resolve(process.cwd(), args.schema);
  const openApiPath = resolve(process.cwd(), args.openapi);

  let sqlContent;
  let openApiContent;

  try {
    sqlContent = readFileSync(schemaPath, 'utf-8');
  } catch (err) {
    console.error(color.red(`✖ Error: could not read SQL schema file at ${schemaPath}`));
    console.error(color.gray(err.message));
    process.exit(1);
  }

  try {
    openApiContent = readFileSync(openApiPath, 'utf-8');
  } catch (err) {
    console.error(color.red(`✖ Error: could not read OpenAPI file at ${openApiPath}`));
    console.error(color.gray(err.message));
    process.exit(1);
  }

  let openApiDoc;
  try {
    openApiDoc = JSON.parse(openApiContent);
  } catch (err) {
    console.error(color.red(`✖ Error: OpenAPI file is not valid JSON.`));
    console.error(color.gray(err.message));
    process.exit(1);
  }

  const sqlTables = parseSqlSchema(sqlContent);
  const openApiSchemas = parseOpenApiSchemas(openApiDoc);

  if (sqlTables.size === 0) {
    console.error(color.yellow('⚠ Warning: no CREATE TABLE statements found in the SQL schema file.'));
  }
  if (openApiSchemas.size === 0) {
    console.error(color.yellow('⚠ Warning: no schemas found under components.schemas in the OpenAPI file.'));
  }

  const report = compareSchemas(sqlTables, openApiSchemas);
  const totalIssues = printReport(report);

  process.exit(totalIssues === 0 ? 0 : 1);
}

main();
