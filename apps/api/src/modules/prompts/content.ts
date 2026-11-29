// Validation and mapping of prompt content, shared by save, restore, import and the playground.
import { analyzeVariables, checkJsonSchema, parseTemplate, variableUses } from '@triggerx/core';
import type { PromptDoc, PromptSnapshotDoc, PromptVersionDoc, ProviderConnectionDoc } from '@triggerx/db';
import { toObjectId } from '@triggerx/db';
import type {
  PromptContent,
  PromptDetail,
  PromptSnapshot,
  PromptSummary,
  PromptVersion,
  PromptVersionSummary,
  TemplateIssue,
} from '@triggerx/shared';
import { ValidationError } from '../../errors';

export interface FieldIssue {
  path: string;
  message: string;
}

const where = (issue: TemplateIssue) =>
  issue.line > 0 ? ` (line ${issue.line}, column ${issue.column})` : '';

/**
 * Problems that make content unsavable (P5-02): template syntax errors, variables used in the
 * template or system prompt without a definition, and unusable JSON Schemas.
 */
export function contentIssues(content: PromptContent, prefix = 'body'): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const system = parseTemplate(content.systemPrompt);
  const template = parseTemplate(content.template);
  for (const [field, parsed] of [
    ['systemPrompt', system],
    ['template', template],
  ] as const) {
    for (const error of parsed.errors)
      issues.push({ path: `${prefix}.${field}`, message: `${error.message}${where(error)}` });
  }
  if (!content.template.trim())
    issues.push({ path: `${prefix}.template`, message: 'The template cannot be empty' });
  const defined = new Set(content.variables.map((v) => v.name));
  for (const [name, nodes] of variableUses([system, template])) {
    if (!defined.has(name)) {
      const first = nodes[0];
      issues.push({
        path: `${prefix}.variables`,
        message: `Unknown variable "${name}"${first ? where({ message: '', line: first.line, column: first.column }) : ''}: add it to the variables`,
      });
    }
  }
  content.variables.forEach((variable, index) => {
    if (variable.type === 'enum' && variable.options.length === 0) {
      issues.push({
        path: `${prefix}.variables.${index}.options`,
        message: `${variable.name}: an enum needs at least one option`,
      });
    }
  });
  const { settings } = content;
  if (settings.jsonSchema && settings.outputFormat !== 'json') {
    issues.push({
      path: `${prefix}.settings.jsonSchema`,
      message: 'A JSON Schema can only be set for JSON output',
    });
  }
  if (settings.jsonSchema) {
    for (const problem of checkJsonSchema(settings.jsonSchema))
      issues.push({ path: `${prefix}.settings.jsonSchema`, message: problem.message });
  }
  return issues;
}

export function assertValidContent(content: PromptContent): void {
  const issues = contentIssues(content);
  if (issues.length)
    throw new ValidationError(issues, 'The prompt has problems that must be fixed before saving');
}

/** Variable warnings (not blocking): unused definitions, type mismatches. */
export function contentWarnings(
  content: Pick<PromptContent, 'systemPrompt' | 'template' | 'variables'>,
): TemplateIssue[] {
  return analyzeVariables([content.systemPrompt, content.template], content.variables).warnings;
}

export function toSnapshotDoc(snapshot: PromptSnapshot): PromptSnapshotDoc {
  return {
    name: snapshot.name,
    description: snapshot.description,
    tags: [...new Set(snapshot.tags)],
    systemPrompt: snapshot.systemPrompt,
    template: snapshot.template,
    variables: snapshot.variables.map((v) => ({ ...v, options: v.type === 'enum' ? v.options : [] })),
    settings: {
      ...snapshot.settings,
      connectionId: snapshot.settings.connectionId ? toObjectId(snapshot.settings.connectionId) : null,
      jsonSchema: snapshot.settings.outputFormat === 'json' ? snapshot.settings.jsonSchema : null,
    },
  };
}

export function fromSnapshotDoc(doc: PromptSnapshotDoc): PromptSnapshot {
  return {
    name: doc.name,
    description: doc.description,
    tags: doc.tags,
    systemPrompt: doc.systemPrompt,
    template: doc.template,
    variables: doc.variables.map((v) => ({
      name: v.name,
      type: v.type,
      required: v.required,
      defaultValue: v.defaultValue ?? null,
      description: v.description ?? '',
      options: v.options ?? [],
    })),
    settings: {
      connectionId: doc.settings.connectionId ? doc.settings.connectionId.toString() : null,
      model: doc.settings.model ?? null,
      temperature: doc.settings.temperature ?? null,
      maxTokens: doc.settings.maxTokens ?? null,
      topP: doc.settings.topP ?? null,
      outputFormat: doc.settings.outputFormat,
      jsonSchema: doc.settings.jsonSchema ?? null,
    },
  };
}

export type ConnectionLookup = ReadonlyMap<string, Pick<ProviderConnectionDoc, 'name' | 'type'>>;

export function toSummary(doc: PromptDoc, connections: ConnectionLookup): PromptSummary {
  const connectionId = doc.settings.connectionId?.toString() ?? null;
  const connection = connectionId ? connections.get(connectionId) : undefined;
  return {
    id: doc._id.toString(),
    name: doc.name,
    description: doc.description,
    tags: doc.tags,
    latestVersion: doc.latestVersion,
    connection:
      connectionId && connection ? { id: connectionId, name: connection.name, type: connection.type } : null,
    model: doc.settings.model ?? null,
    outputFormat: doc.settings.outputFormat,
    archived: doc.archivedAt !== null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function toVersionSummary(v: Omit<PromptVersionDoc, 'snapshot'>): PromptVersionSummary {
  return {
    version: v.version,
    author: v.authorName,
    note: v.note,
    restoredFrom: v.restoredFrom ?? null,
    createdAt: v.createdAt.toISOString(),
  };
}

export function toVersion(v: PromptVersionDoc): PromptVersion {
  return { ...toVersionSummary(v), snapshot: fromSnapshotDoc(v.snapshot) };
}

export function toDetail(
  doc: PromptDoc,
  versions: Array<Omit<PromptVersionDoc, 'snapshot'>>,
  connections: ConnectionLookup,
): PromptDetail {
  const snapshot = fromSnapshotDoc(doc);
  return {
    ...toSummary(doc, connections),
    systemPrompt: snapshot.systemPrompt,
    template: snapshot.template,
    variables: snapshot.variables,
    settings: snapshot.settings,
    versions: versions.map(toVersionSummary),
    createdAt: doc.createdAt.toISOString(),
  };
}
