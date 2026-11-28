import { describe, expect, it } from 'vitest';
import { readInputForm } from '../../src/server/asks/input-form.ts';

/** A form of one field. */
const formOf = (field: unknown) => ({ type: 'object', properties: { field } });

describe("reading an MCP server's form", () => {
  it('reads each field shape with its keywords, its title, description and default', () => {
    const schema = {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          title: 'Name',
          description: 'Who',
          default: 'Ann',
          minLength: 1,
          maxLength: 20,
        },
        mail: { type: 'string', format: 'email' },
        site: { type: 'string', format: 'uri' },
        day: { type: 'string', format: 'date' },
        at: { type: 'string', format: 'date-time' },
        height: { type: 'number', minimum: 0.5, maximum: 3, default: 1.7 },
        floors: { type: 'integer', minimum: 1, maximum: 5 },
        garden: { type: 'boolean', title: 'Garden', default: false },
        color: {
          type: 'string',
          enum: ['red', 'blue'],
          enumNames: ['Red', 'Blue'],
          default: 'red',
        },
        size: {
          type: 'string',
          oneOf: [
            { const: 's', title: 'Small' },
            { const: 'l', title: 'Large' },
          ],
        },
        rooms: {
          type: 'array',
          items: { type: 'string', enum: ['kitchen', 'bath'] },
          minItems: 1,
          maxItems: 2,
          default: ['kitchen'],
        },
        tags: {
          type: 'array',
          items: {
            anyOf: [
              { const: 'a', title: 'A' },
              { const: 'b', title: 'B' },
            ],
          },
        },
      },
      required: ['name'],
    };

    expect(readInputForm(schema)).toEqual(schema);
  });

  it("keeps the properties in the server's order, and required as given", () => {
    const form = readInputForm({
      type: 'object',
      properties: {
        zeta: { type: 'boolean' },
        alpha: { type: 'boolean' },
        mid: { type: 'boolean' },
      },
      required: ['mid', 'zeta'],
    });

    expect(Object.keys(form?.properties ?? {})).toEqual(['zeta', 'alpha', 'mid']);
    expect(form?.required).toEqual(['mid', 'zeta']);
  });

  it('reads a form of no properties, and one with no required', () => {
    expect(readInputForm({ type: 'object', properties: {} })).toEqual({
      type: 'object',
      properties: {},
    });
    expect(readInputForm(formOf({ type: 'boolean' }))).not.toHaveProperty('required');
  });

  it('leaves out the top-level keys other than type, properties and required', () => {
    const form = readInputForm({
      ...formOf({ type: 'boolean' }),
      additionalProperties: false,
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'A form',
    });

    expect(Object.keys(form ?? {})).toEqual(['type', 'properties']);
  });

  it.each([
    ['no object', 'form'],
    ['a list', []],
    ['null', null],
    ['no type', { properties: {} }],
    ['another type', { type: 'array', properties: {} }],
  ])('does not read a schema that is %s', (_, schema) => {
    expect(readInputForm(schema)).toBeUndefined();
  });

  it.each([
    ['no properties', { type: 'object' }],
    ['properties no object', { type: 'object', properties: [] }],
    ['a property no object', { type: 'object', properties: { field: 'text' } }],
  ])('does not read a form with %s', (_, schema) => {
    expect(readInputForm(schema)).toBeUndefined();
  });

  it.each([
    ['no list', 'field'],
    ['a name no text', [1]],
    ['a name twice', ['field', 'field']],
    ['a name not among the properties', ['other']],
  ])('does not read a form whose required is %s', (_, required) => {
    expect(readInputForm({ ...formOf({ type: 'boolean' }), required })).toBeUndefined();
  });

  it.each([
    ['pattern on a text', { type: 'string', pattern: '^a$' }],
    ['multipleOf on a number', { type: 'number', multipleOf: 2 }],
    ['enum on a yes-or-no', { type: 'boolean', enum: [true] }],
    ['minLength on a number', { type: 'number', minLength: 1 }],
    ['an x- keyword', { type: 'string', 'x-hint': 'three letters' }],
    ['items on a text', { type: 'string', items: { type: 'string', enum: ['a'] } }],
    ['format on a choice', { type: 'string', enum: ['a'], format: 'email' }],
    [
      'minimum on several choices',
      { type: 'array', items: { type: 'string', enum: ['a'] }, minimum: 1 },
    ],
  ])('does not read a field with a keyword outside its shape: %s', (_, field) => {
    expect(readInputForm(formOf(field))).toBeUndefined();
  });

  it.each([
    ['no type', { title: 'What' }],
    ['a type outside the five', { type: 'null' }],
    ['a nested object', { type: 'object', properties: { street: { type: 'string' } } }],
    ['a list of types', { type: ['string', 'null'] }],
  ])('does not read a field with %s', (_, field) => {
    expect(readInputForm(formOf(field))).toBeUndefined();
  });

  it.each([
    [
      'enum and oneOf on one text',
      { type: 'string', enum: ['a'], oneOf: [{ const: 'a', title: 'A' }] },
    ],
    [
      'items with both enum and anyOf',
      {
        type: 'array',
        items: { type: 'string', enum: ['a'], anyOf: [{ const: 'a', title: 'A' }] },
      },
    ],
  ])('does not read a field of two shapes at once: %s', (_, field) => {
    expect(readInputForm(formOf(field))).toBeUndefined();
  });

  it.each([
    ['minLength -1', { type: 'string', minLength: -1 }],
    ['minLength 1.5', { type: 'string', minLength: 1.5 }],
    ["minLength '3'", { type: 'string', minLength: '3' }],
    ["maximum '5'", { type: 'number', maximum: '5' }],
    ['minItems -1', { type: 'array', items: { type: 'string', enum: ['a'] }, minItems: -1 }],
    ['title 3', { type: 'boolean', title: 3 }],
    ['description {}', { type: 'boolean', description: {} }],
    ["a text's default no text", { type: 'string', default: 1 }],
  ])('does not read a field whose keyword has the wrong type: %s', (_, field) => {
    expect(readInputForm(formOf(field))).toBeUndefined();
  });

  it('does not read a number whose minimum is over its maximum; reads one where they are equal', () => {
    expect(readInputForm(formOf({ type: 'number', minimum: 3, maximum: 2 }))).toBeUndefined();
    expect(readInputForm(formOf({ type: 'number', minimum: 2, maximum: 2 }))).toEqual(
      formOf({ type: 'number', minimum: 2, maximum: 2 }),
    );
  });

  it.each([
    ['an empty enum', { type: 'string', enum: [] }],
    ['an enum value no text', { type: 'string', enum: ['a', 1] }],
    ['an enum value twice', { type: 'string', enum: ['a', 'a'] }],
    ['enumNames of another length', { type: 'string', enum: ['a', 'b'], enumNames: ['A'] }],
    ['enumNames no texts', { type: 'string', enum: ['a'], enumNames: [1] }],
  ])('does not read a choice with %s', (_, field) => {
    expect(readInputForm(formOf(field))).toBeUndefined();
  });

  it.each([
    ['an empty oneOf', { type: 'string', oneOf: [] }],
    ['an entry with no const', { type: 'string', oneOf: [{ title: 'A' }] }],
    ['an entry with no title', { type: 'string', oneOf: [{ const: 'a' }] }],
    ['a const no text', { type: 'string', oneOf: [{ const: 1, title: 'A' }] }],
    [
      'a const twice',
      {
        type: 'string',
        oneOf: [
          { const: 'a', title: 'A' },
          { const: 'a', title: 'B' },
        ],
      },
    ],
    ['an empty anyOf', { type: 'array', items: { anyOf: [] } }],
    ['an anyOf entry with no title', { type: 'array', items: { anyOf: [{ const: 'a' }] } }],
  ])('does not read titled choices with %s', (_, field) => {
    expect(readInputForm(formOf(field))).toBeUndefined();
  });

  it.each(['ipv4', ''])('does not read a text of the format %j', (format) => {
    expect(readInputForm(formOf({ type: 'string', format }))).toBeUndefined();
  });

  it.each([
    ['no items', { type: 'array' }],
    ['items of numbers', { type: 'array', items: { type: 'number', enum: ['a'] } }],
    ['items of free texts', { type: 'array', items: { type: 'string' } }],
  ])('does not read several choices with %s', (_, field) => {
    expect(readInputForm(formOf(field))).toBeUndefined();
  });

  it('gives a form of its own: changing the schema afterwards changes nothing of it', () => {
    const schema = {
      type: 'object',
      properties: { color: { type: 'string', enum: ['red', 'blue'] } },
      required: ['color'],
    };
    const form = readInputForm(schema);

    schema.properties.color.enum.push('green');
    schema.required.push('other');

    expect(form).toEqual({
      type: 'object',
      properties: { color: { type: 'string', enum: ['red', 'blue'] } },
      required: ['color'],
    });
  });
});
