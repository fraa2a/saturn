// Writes JSON in fewer characters without losing data: no indentation, and arrays of similar objects as tables.
// The table idea is Headroom's csv-schema (https://github.com/headroomlabs-ai/headroom); the format is Saturn's own.
//
//   {"total":2,"servers":<table 1>}
//
//   <table 1>, 2 rows
//   id,name,owner.team,tags
//   1,web,core,["a","b"]
//   2,"4",,[]
//
// A cell is bare text or a JSON value. Text that would read as JSON is quoted, and an empty cell is a missing key.

import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";

export interface CompactJson {
	text: string;
	hasTables: boolean;
	/** Whether a text that holds JSON itself was written as `json(...)`. */
	hasInnerJson: boolean;
}

const MIN_ROWS = 5;
/** In wider tables a reader loses track of which cell belongs to which column. */
const MAX_COLUMNS = 16;
/** Levels of nested objects that become columns such as `owner.team`. */
const MAX_DEPTH = 4;
/** Shorter texts stay quoted. MCP servers often put a whole document into one text. */
const MIN_INNER_JSON = 500;
const JSON_TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|\s+|[^\s"]+/g;
const LITERAL = /^(true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?)$/;
const BARE_TEXT = /^[^\s,"[{<\p{Cc}]([^,"\p{Cc}]*[^\s,"\p{Cc}])?$/u;

/** The compact form of a JSON document or of one JSON object per line. Undefined for anything else. */
export function compactJson(source: string): CompactJson | undefined {
	const value = parseExactly(source) ?? parseLines(source);
	if (value === undefined) return undefined;
	const output: Output = { tables: [], hasInnerJson: false };
	const root = render(value, output);
	const tables = output.tables.map((table, index) => `<table ${index + 1}>, ${table}`);
	const text = root === "<table 1>" ? tables[0]! : [root, ...tables].join("\n\n");
	return { text, hasTables: tables.length > 0, hasInnerJson: output.hasInnerJson };
}

/** Parses an object or array. Undefined when parsing would change it: repeated keys, `1.0`, very long numbers. */
function parseExactly(source: string): JsonValue | undefined {
	if (!/^\s*[[{]/.test(source)) return undefined;
	try {
		const value = JSON.parse(source) as JsonValue;
		const written = source.replace(JSON_TOKEN, (token) => {
			if (token.startsWith('"')) return JSON.stringify(JSON.parse(token));
			return token.trim();
		});
		return written === JSON.stringify(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

function parseLines(source: string): JsonValue | undefined {
	const lines = source.trim().split("\n");
	if (lines.length < MIN_ROWS || !lines.every((line) => line.startsWith("{"))) return undefined;
	const values: JsonValue[] = [];
	for (const line of lines) {
		const value = parseExactly(line);
		if (value === undefined) return undefined;
		values.push(value);
	}
	return values;
}

interface Output {
	/** Each table's row count, header and rows, in the order of their numbers. */
	tables: string[];
	hasInnerJson: boolean;
}

function render(value: JsonValue, output: Output): string {
	if (typeof value === "string" && value.length >= MIN_INNER_JSON) {
		const inner = parseExactly(value);
		if (inner === undefined) return JSON.stringify(value);
		output.hasInnerJson = true;
		return `json(${render(inner, output)})`;
	}
	if (Array.isArray(value)) {
		const rows = value.length >= MIN_ROWS && value.every(isObject) ? renderTable(value) : undefined;
		if (rows && rows.length < JSON.stringify(value).length) {
			const table = `${value.length} rows\n${rows}`;
			// MCP servers often send the same data twice, as text and as structured content.
			let index = output.tables.indexOf(table);
			if (index === -1) index = output.tables.push(table) - 1;
			return `<table ${index + 1}>`;
		}
		return `[${value.map((item) => render(item, output)).join(",")}]`;
	}
	if (isObject(value)) {
		const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${render(item, output)}`);
		return `{${entries.join(",")}}`;
	}
	return JSON.stringify(value);
}

function renderTable(rows: JsonObject[]): string | undefined {
	const columns = findColumns(rows, "", MAX_DEPTH);
	if (columns.length > MAX_COLUMNS) return undefined;
	const lines = [columns.map((column) => column.name).join(",")];
	for (let row = 0; row < rows.length; row++) lines.push(columns.map((column) => column.cells[row]).join(","));
	return lines.join("\n");
}

interface Column {
	name: string;
	cells: string[];
}

function findColumns(rows: (JsonObject | undefined)[], prefix: string, depth: number): Column[] {
	const keys = new Set(rows.flatMap((row) => (row ? Object.keys(row) : [])));
	return [...keys].flatMap((key) => {
		const values = rows.map((row) => (row && Object.hasOwn(row, key) ? row[key] : undefined));
		// A dot separates nested keys, so a key that holds one is quoted.
		const name = prefix + (key.includes(".") ? JSON.stringify(key) : renderText(key));
		if (
			depth > 0 &&
			values.every((value) => value === undefined || (isObject(value) && Object.keys(value).length > 0))
		) {
			return findColumns(values as (JsonObject | undefined)[], `${name}.`, depth - 1);
		}
		return [{ name, cells: values.map(renderCell) }];
	});
}

function renderCell(value: JsonValue | undefined): string {
	if (value === undefined) return "";
	return typeof value === "string" ? renderText(value) : JSON.stringify(value);
}

function renderText(text: string): string {
	return BARE_TEXT.test(text) && !LITERAL.test(text) ? text : JSON.stringify(text);
}

function isObject(value: JsonValue): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
