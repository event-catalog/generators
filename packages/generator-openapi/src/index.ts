import utils from '@eventcatalog/sdk';
import { readFile } from 'node:fs/promises';
import fs from 'node:fs/promises';
import chalk from 'chalk';

import { defaultMarkdown as generateMarkdownForDomain } from './utils/domains';
import { buildService, getSummary } from './utils/services';
import { buildMessage } from './utils/messages';
import { getOperationsByType, getExamplesByOperationId, validateAndDereferenceOpenAPI } from './utils/openapi';
import { Domain, Service, Message, Operation, Pointer } from './types';
import { getMessageTypeUtils } from './utils/catalog-shorthand';
import { OpenAPI } from 'openapi-types';
import yaml from 'js-yaml';
import { join } from 'node:path';
import pkgJSON from '../package.json';
import { checkForPackageUpdate } from '../../../shared/check-for-package-update';
import { isVersionGreaterThan, isVersionLessThan, isNewerVersion, isSameVersion } from './utils/versions';
import { mergeSpecifications, type Specification, type Specifications } from './utils/specifications';
import { filterMessagesByRoutes, mergeSends } from './utils/consumers';

type MESSAGE_TYPE = 'command' | 'query' | 'event';
export type HTTP_METHOD = 'POST' | 'GET' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS' | 'QUERY';
export type HTTP_METHOD_TO_MESSAGE_TYPE = Partial<Record<HTTP_METHOD, MESSAGE_TYPE>>;

type Props = {
  services: Service[];
  messages?: Message;
  domain?: Domain;
  debug?: boolean;
  saveParsedSpecFile?: boolean;
  writeFilesToRoot?: boolean;
  sidebarBadgeType?: 'HTTP_METHOD' | 'MESSAGE_TYPE';
  httpMethodsToMessages?: HTTP_METHOD_TO_MESSAGE_TYPE;
  preserveExistingMessages?: boolean;
  parseExamples?: boolean;
  /**
   * Group messages in the visualiser by a derived value.
   * - `'x-extension'`: Use the `x-eventcatalog-group` extension on each operation.
   * - `'path-prefix'`: Derive the group from the first meaningful URL path segment
   *    (skips common prefixes like `api`, `v1`, `v2`).
   * - `'single-group'`: Put every operation into one group (labelled `operations`).
   *    Useful for large APIs where the visualiser would otherwise render hundreds
   *    of top-level nodes.
   */
  groupMessagesBy?: 'x-extension' | 'path-prefix' | 'single-group';
};

const findMessageInCatalog = async (id: string, version?: string) => {
  const { getEvent, getCommand, getQuery } = utils(process.env.PROJECT_DIR as string);
  for (const getMessage of [getCommand, getEvent, getQuery]) {
    const found = await getMessage(id, version || 'latest');
    if (found) return found;
  }
  return undefined;
};

const toUniqueArray = (array: Pointer[]) => {
  return array.filter((item, index, self) => index === self.findIndex((t) => t.id === item.id && t.version === item.version));
};

const stringifySchema = (schema: unknown) => {
  const seen = new WeakSet();

  return JSON.stringify(
    schema,
    (_key, value) => {
      if (typeof value === 'object' && value !== null) {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
      }
      return value;
    },
    2
  );
};

// Merge freshly-generated pointers with pointers already in the catalog, letting the
// freshly-generated ones win on id+version collisions. This ensures fields derived from
// current generator options (e.g. `group`) reflect the latest config on re-runs, while
// still preserving any catalog-only pointers that were added by hand.
const mergePointersPreferringFresh = (fresh: Pointer[], existing: Pointer[]): Pointer[] => {
  const freshKeys = new Set(fresh.map((p) => `${p.id}@${p.version}`));
  const existingOnly = existing.filter((p) => !freshKeys.has(`${p.id}@${p.version}`));
  return [...fresh, ...existingOnly];
};

// Warn the user when a spec is large enough that the visualiser becomes hard to read without grouping.
const LARGE_SPEC_OPERATION_THRESHOLD = 50;

// Matches common API versioning segments like "api", "v1", "v2", "v10", etc.
const isSkippableSegment = (segment: string): boolean => /^(api|v\d+)$/i.test(segment);

/**
 * Extract the first meaningful path segment from a URL path,
 * skipping common prefixes like /api, /v1, /v2, etc.
 */
const getPathPrefix = (path: string): string | undefined => {
  const segments = path.split('/').filter(Boolean);
  const meaningful = segments.filter((s) => !isSkippableSegment(s));
  return meaningful.find((s) => !s.startsWith('{'));
};

/**
 * Build a set of path prefixes shared by 2+ operations.
 * Prefixes with only a single operation aren't worth grouping. Counts operations
 * rather than distinct paths so that multiple verbs on the same path (e.g.
 * GET/POST/PUT on /basket) still group together.
 */
const buildGroupablePrefixes = (operations: Operation[]): Set<string> => {
  const prefixCounts = new Map<string, number>();
  for (const op of operations) {
    const prefix = getPathPrefix(op.path);
    if (!prefix) continue;
    prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1);
  }
  const groupable = new Set<string>();
  for (const [prefix, count] of prefixCounts) {
    if (count >= 2) groupable.add(prefix);
  }
  return groupable;
};

/**
 * Derive a group name for a message based on the configured strategy.
 * For 'path-prefix', groupablePrefixes must be pre-built from all operations
 * using buildGroupablePrefixes().
 */
const getMessageGroup = (
  operation: Operation,
  groupMessagesBy?: Props['groupMessagesBy'],
  groupablePrefixes?: Set<string>
): string | undefined => {
  if (!groupMessagesBy) return undefined;

  if (groupMessagesBy === 'x-extension') {
    return operation.extensions?.['x-eventcatalog-group'] || undefined;
  }

  if (groupMessagesBy === 'single-group') {
    return 'operations';
  }

  if (groupMessagesBy === 'path-prefix') {
    const prefix = getPathPrefix(operation.path);
    if (!prefix) return undefined;

    // Only group if this prefix is shared by multiple distinct paths
    if (!groupablePrefixes?.has(prefix)) return undefined;

    return `/${prefix}`;
  }

  return undefined;
};

// Helper to fetch authenticated URLs and parse the spec in memory
const fetchAuthenticatedSpec = async (specUrl: string, headers: Record<string, string>): Promise<OpenAPI.Document> => {
  const response = await fetch(specUrl, { method: 'GET', headers });
  if (!response.ok) {
    throw new Error(`Failed to fetch file: ${specUrl}, status: ${response.status}`);
  }
  const content = await response.text();
  const contentType = response.headers.get('content-type') || '';

  // Use Content-Type header if available, otherwise try JSON then YAML
  if (contentType.includes('json')) {
    return JSON.parse(content) as OpenAPI.Document;
  }
  if (contentType.includes('yaml')) {
    return yaml.load(content) as OpenAPI.Document;
  }

  // Fallback: try JSON first, then YAML
  try {
    return JSON.parse(content) as OpenAPI.Document;
  } catch {
    return yaml.load(content) as OpenAPI.Document;
  }
};

export default async (_: any, options: Props) => {
  if (!process.env.PROJECT_DIR) {
    process.env.PROJECT_DIR = process.cwd();
  }

  if (!process.env.PROJECT_DIR) {
    throw new Error('Please provide catalog url (env variable PROJECT_DIR)');
  }

  // Check for package update
  await checkForPackageUpdate(pkgJSON.name);
  const {
    getDomain,
    versionDomain,
    writeDomain,
    addServiceToDomain,
    getService,
    versionService,
    writeService,
    addFileToService,
    getResourcePath,
  } = utils(process.env.PROJECT_DIR);

  const { services = [], saveParsedSpecFile = false } = options;

  for (const serviceSpec of services) {
    const specFiles = Array.isArray(serviceSpec.path) ? serviceSpec.path : [serviceSpec.path];

    const specs = specFiles.map(async (specFile) => {
      try {
        const isUrl = specFile.startsWith('http');
        const hasHeaders = serviceSpec.headers && Object.keys(serviceSpec.headers).length > 0;

        let document: OpenAPI.Document;

        // If URL with headers, fetch and parse in memory
        if (isUrl && hasHeaders) {
          const parsedSpec = await fetchAuthenticatedSpec(specFile, serviceSpec.headers!);
          document = (await validateAndDereferenceOpenAPI(parsedSpec)) as OpenAPI.Document;
        } else {
          document = (await validateAndDereferenceOpenAPI(specFile)) as OpenAPI.Document;
        }

        return {
          document,
          path: specFile,
          version: document.info.version,
        };
      } catch (error) {
        console.error(chalk.red(`Failed to parse OpenAPI file: ${specFile}`));
        console.error(chalk.red(error));
        return null;
      }
    });

    const validSpecs = await Promise.all(specs);
    const validSpecFiles = validSpecs.filter((v) => v !== null);

    if (validSpecFiles.length === 0) continue;

    // One service configuration entry represents one service version. When the
    // version is omitted, infer it from the newest OpenAPI document while keeping
    // every configured path as a specification of that service version.
    const inferredServiceVersion = validSpecFiles.reduce(
      (latest, specification) => (isNewerVersion(specification.version, latest) ? specification.version : latest),
      validSpecFiles[0].version
    );
    const serviceVersion = serviceSpec.version || inferredServiceVersion;

    for (const specification of validSpecFiles) {
      const document = specification.document;
      const version = serviceVersion;
      const specPath = specification.path;

      const service = buildService(
        { ...serviceSpec, path: specPath, version: serviceVersion },
        document,
        serviceSpec.generateMarkdown
      );
      const setMessageOwnersToServiceOwners = serviceSpec.setMessageOwnersToServiceOwners ?? true;

      let serviceMarkdown = service.markdown;
      let serviceSpecificationsFiles: Array<{ fileName: string; content: string }> = [];
      let serviceSpecifications: Specifications = service.specifications;
      let serviceBadges = null;
      let serviceAttachments = null;
      let configuredWritesTo = service.writesTo || ([] as any);
      let configuredReadsFrom = service.readsFrom || ([] as any);
      const isDomainMarkedAsDraft = options.domain?.draft || null;

      const isServiceMarkedAsDraft =
        // @ts-ignore
        isDomainMarkedAsDraft || document.info?.['x-eventcatalog-draft'] || serviceSpec.draft || null;

      // Manage domain
      if (options.domain) {
        // Try and get the domain
        const { id: domainId, name: domainName, version: domainVersion } = options.domain;
        const domain = await getDomain(options.domain.id, domainVersion || 'latest');
        const currentDomain = await getDomain(options.domain.id, 'latest');

        console.log(chalk.blue(`\nProcessing domain: ${domainName} (v${domainVersion})`));

        // Found a domain, but the versions do not match
        if (currentDomain && currentDomain.version !== domainVersion) {
          await versionDomain(domainId);
          console.log(chalk.cyan(` - Versioned previous domain (v${currentDomain.version})`));
        }

        // Do we need to create a new domain?
        if (!domain || (domain && domain.version !== domainVersion)) {
          const generatedMarkdownForDomain = generateMarkdownForDomain();
          await writeDomain({
            id: domainId,
            name: domainName,
            version: domainVersion,
            markdown: options.domain?.generateMarkdown
              ? options.domain.generateMarkdown({ domain: options.domain, markdown: generatedMarkdownForDomain })
              : generatedMarkdownForDomain,
            ...(options.domain?.owners ? { owners: options.domain.owners } : {}),
            ...(isDomainMarkedAsDraft && { draft: true }),
          });
          console.log(chalk.cyan(` - Domain (v${domainVersion}) created`));
        }

        if (currentDomain && currentDomain.version === domainVersion) {
          console.log(chalk.yellow(` - Domain (v${domainVersion}) already exists, skipped creation...`));
        }

        // Add the service to the domain
        await addServiceToDomain(domainId, { id: service.id, version: service.version }, domainVersion);
      }

      // Check if service is already defined... if the versions do not match then create service.
      const latestServiceInCatalog = await getService(service.id, 'latest');
      const versionTheService = latestServiceInCatalog && isVersionGreaterThan(version, latestServiceInCatalog.version);
      console.log(chalk.blue(`Processing service: ${document.info.title} (v${version})`));

      // Have to ../ as the SDK will put the files into hard coded folders
      // Use getResourcePath to resolve the actual domain location (supports subdomains)
      let servicePath = join('../', 'services', service.id);
      if (options.domain) {
        const domainResource = await getResourcePath(
          process.env.PROJECT_DIR as string,
          options.domain.id,
          options.domain.version
        );
        if (domainResource) {
          servicePath = join('../', domainResource.directory, 'services', service.id);
        } else {
          servicePath = join('../', 'domains', options.domain.id, 'services', service.id);
        }
      } else if (latestServiceInCatalog) {
        // No domain configured, but the service already exists somewhere in the catalog
        // (e.g. inside a domain). Write back in-place so we don't duplicate it at /services.
        const existingServiceResource = await getResourcePath(
          process.env.PROJECT_DIR as string,
          service.id,
          latestServiceInCatalog.version
        );
        if (existingServiceResource) {
          servicePath = join('../', existingServiceResource.directory);
        }
      }
      if (options.writeFilesToRoot) {
        servicePath = service.id;
      }

      // If the version is less than the latest service version, we need to write is a versioned service
      if (latestServiceInCatalog && isVersionLessThan(version, latestServiceInCatalog.version)) {
        servicePath = join(servicePath, 'versioned', version);
      }

      // Found a service, and versions do not match, we need to version the one already there
      if (versionTheService) {
        await versionService(service.id);
        console.log(chalk.cyan(` - Versioned previous service (v${latestServiceInCatalog.version})`));
      }

      // Process all messages for the OpenAPI spec
      let { sends, receives, allGeneratedMessages } = await processMessagesForOpenAPISpec(specPath, document, servicePath, {
        ...options,
        owners: setMessageOwnersToServiceOwners ? service.owners : [],
        serviceHasMultipleSpecFiles: Array.isArray(serviceSpec.path),
        isDraft: isServiceMarkedAsDraft,
        serviceId: service.id,
        serviceVersion: service.version,
      });

      let owners = service.owners || [];
      let repository = null;
      let styles = null;
      let serviceDiagrams = null;
      let serviceFlows = null;
      let serviceEntities = null;
      let serviceWritesTo = configuredWritesTo;
      let serviceReadsFrom = configuredReadsFrom;

      if (latestServiceInCatalog) {
        serviceMarkdown = latestServiceInCatalog.markdown;
        // Merge fresh sends (carrying current `group` values derived from groupMessagesBy)
        // with any catalog-only pointers, preferring the fresh ones on id+version collisions.
        sends = mergePointersPreferringFresh(sends, latestServiceInCatalog.sends || []);
        owners = latestServiceInCatalog.owners || ([] as any);
        repository = latestServiceInCatalog.repository || null;
        styles = latestServiceInCatalog.styles || null;
        serviceBadges = latestServiceInCatalog.badges || null;
        serviceAttachments = latestServiceInCatalog.attachments || null;
        serviceDiagrams = latestServiceInCatalog.diagrams || null;
        serviceFlows = latestServiceInCatalog.flows || null;
        serviceEntities = latestServiceInCatalog.entities || null;
        serviceWritesTo = latestServiceInCatalog.writesTo || ([] as any);
        serviceReadsFrom = latestServiceInCatalog.readsFrom || ([] as any);
        // Specifications accumulate when multiple paths target the same service
        // version. Across service versions, preserve non-OpenAPI specifications,
        // but keep each generated OpenAPI contract with the version that produced it.
        const specificationsToPreserve = isSameVersion(latestServiceInCatalog.version, version)
          ? latestServiceInCatalog.specifications
          : toSpecificationEntries(latestServiceInCatalog.specifications).filter((spec) => spec.type !== 'openapi');
        serviceSpecificationsFiles = await getExistingSpecificationFiles(service.id, specificationsToPreserve);
        serviceSpecifications = mergeSpecifications(specificationsToPreserve, serviceSpecifications, {
          preferArray: true,
        });

        // Match found, override it
        if (latestServiceInCatalog.version === version) {
          // @ts-ignore
          receives = latestServiceInCatalog.receives
            ? mergePointersPreferringFresh(receives, latestServiceInCatalog.receives as Pointer[])
            : receives;

          serviceWritesTo = latestServiceInCatalog.writesTo
            ? toUniqueArray([...latestServiceInCatalog.writesTo, ...configuredWritesTo])
            : configuredWritesTo;
          serviceReadsFrom = latestServiceInCatalog.readsFrom
            ? toUniqueArray([...latestServiceInCatalog.readsFrom, ...configuredReadsFrom])
            : configuredReadsFrom;
        }
      }

      await writeService(
        {
          ...service,
          name: serviceSpec.name || service.name,
          summary: serviceSpec.summary || service.summary,
          badges: serviceBadges || service.badges,
          markdown: serviceMarkdown,
          specifications: serviceSpecifications,
          sends,
          receives,
          ...(owners ? { owners } : {}),
          ...(repository ? { repository } : {}),
          ...(styles ? { styles } : {}),
          ...(serviceDiagrams ? { diagrams: serviceDiagrams } : {}),
          ...(serviceFlows ? { flows: serviceFlows } : {}),
          ...(serviceEntities ? { entities: serviceEntities } : {}),
          ...(isServiceMarkedAsDraft ? { draft: true } : {}),
          ...(serviceAttachments ? { attachments: serviceAttachments } : {}),
          ...(serviceWritesTo.length > 0 ? { writesTo: serviceWritesTo } : {}),
          ...(serviceReadsFrom.length > 0 ? { readsFrom: serviceReadsFrom } : {}),
        },
        { path: join(servicePath), override: true }
      );

      // What files need added to the service (specification files)
      const specFiles = [
        // add any previous spec files to the list
        ...serviceSpecificationsFiles,
        {
          content: saveParsedSpecFile
            ? getParsedSpecFile({ ...serviceSpec, path: specPath }, document)
            : await getRawSpecFile({ ...serviceSpec, path: specPath }),
          fileName: service.schemaPath,
        },
      ];

      for (const specFile of specFiles) {
        await addFileToService(
          service.id,
          {
            fileName: specFile.fileName,
            content: specFile.content,
          },
          version
        );
      }

      console.log(chalk.cyan(` - Service (v${version}) created`));

      // Process consumer services
      const consumers = serviceSpec.consumers || [];
      for (const consumer of consumers) {
        const filteredSends = filterMessagesByRoutes(allGeneratedMessages, consumer.routes);

        // Only update consumers that already exist in the catalog. A consumer may
        // belong to another domain or be generated by a later generator, so creating
        // it here can put a duplicate placeholder service in the producer's domain.
        const existingConsumer = await getService(consumer.id, consumer.version || 'latest');
        if (!existingConsumer) {
          continue;
        }

        const consumerVersion = consumer.version || existingConsumer.version;
        const mergedSends = mergeSends(existingConsumer.sends || [], filteredSends);

        // Resolve the consumer's existing location so we write back in-place
        // Use ../ to escape the SDK's services/ prefix when path is absolute (e.g. inside a domain)
        const consumerResource = await getResourcePath(process.env.PROJECT_DIR as string, consumer.id, consumerVersion);
        const consumerWritePath = consumerResource ? join('../', consumerResource.directory) : consumer.id;

        await writeService(
          {
            ...existingConsumer,
            ...(mergedSends.length > 0 ? { sends: mergedSends } : {}),
          },
          { path: consumerWritePath, override: true }
        );

        console.log(chalk.cyan(` - Consumer service: ${consumer.id} (v${consumerVersion}) processed`));
      }
    }
  }
};

const toSpecificationEntries = (specifications: Specifications): Specification[] => {
  if (!specifications) return [];

  if (Array.isArray(specifications)) {
    return specifications.filter((spec): spec is Specification => Boolean(spec?.type && spec?.path));
  }

  const entries: Specification[] = [];

  if (specifications.openapiPath) entries.push({ type: 'openapi', path: specifications.openapiPath });
  if (specifications.asyncapiPath) entries.push({ type: 'asyncapi', path: specifications.asyncapiPath });
  if (specifications.graphqlPath) entries.push({ type: 'graphql', path: specifications.graphqlPath });

  return entries;
};

const getExistingSpecificationFiles = async (serviceId: string, specifications: Specifications) => {
  const entries = toSpecificationEntries(specifications);
  const uniqueEntries = entries.filter(
    (entry, index, all) => all.findIndex((candidate) => candidate.path === entry.path) === index
  );

  const files = await Promise.all(
    uniqueEntries.map(async (entry) => {
      const filePath = join(process.env.PROJECT_DIR as string, 'services', serviceId, entry.path);

      try {
        const content = await fs.readFile(filePath, 'utf8');
        return { fileName: entry.path, content };
      } catch (error) {
        return undefined;
      }
    })
  );

  return files.filter(Boolean) as Array<{ fileName: string; content: string }>;
};

const processMessagesForOpenAPISpec = async (
  pathToSpec: string,
  document: OpenAPI.Document,
  servicePath: string,
  options: Props & {
    owners: string[];
    pathForMessages?: string;
    serviceHasMultipleSpecFiles: boolean;
    isDraft?: boolean;
    serviceId?: string;
    serviceVersion?: string;
  }
) => {
  // Pass document to avoid re-parsing (needed for authenticated URLs)
  const operations = await getOperationsByType(pathToSpec, options.httpMethodsToMessages, document);
  const sidebarBadgeType = options.sidebarBadgeType || 'HTTP_METHOD';
  const version = options.serviceVersion || document.info.version;
  const preserveExistingMessages = options.preserveExistingMessages ?? true;
  const parseExamples = options.parseExamples ?? true;
  const isDraft = options.isDraft ?? null;

  // Pre-build the set of path prefixes shared by 2+ distinct paths (for path-prefix grouping)
  const groupablePrefixes = options.groupMessagesBy === 'path-prefix' ? buildGroupablePrefixes(operations) : undefined;

  if (!options.groupMessagesBy && operations.length >= LARGE_SPEC_OPERATION_THRESHOLD) {
    console.warn(
      `[generator-openapi] This spec has ${operations.length} operations. The EventCatalog visualiser may be hard to read — consider setting groupMessagesBy: 'path-prefix' or 'single-group' to group them. See https://www.eventcatalog.dev/docs/plugins/openapi/features#group-messages`
    );
  }

  let receives = [],
    sends = [];
  let allGeneratedMessages: Array<{ id: string; version: string; path: string }> = [];

  // Go through all messages
  for (const operation of operations) {
    const { requestBodiesAndResponses, sidebar, messageName, ...message } = await buildMessage(
      pathToSpec,
      document,
      operation,
      options.messages?.generateMarkdown,
      options.messages?.id,
      options.serviceId,
      version
    );
    let messageMarkdown = message.markdown;
    const messageType = operation.type;
    const messageAction = operation.action;
    let messageBadges = null;
    let messageAttachments = null;

    console.log(chalk.blue(`Processing message: ${message.name} (v${message.version})`));

    const {
      addFileToMessage,
      addExampleToMessage,
      writeMessage,
      getMessage,
      versionMessage,
      collection: folder,
    } = getMessageTypeUtils(process.env.PROJECT_DIR as string, messageType);

    // Check if the message already exists in the catalog
    const catalogedMessage = await getMessage(message.id, 'latest');
    let shouldWriteMessage = true;

    if (catalogedMessage) {
      // always preserve badges and attachments
      messageBadges = catalogedMessage.badges || null;
      messageAttachments = catalogedMessage.attachments || null;

      // only keep the markdown if the message is being preserved
      if (preserveExistingMessages) {
        messageMarkdown = catalogedMessage.markdown;
      }

      const catalogedVersion = catalogedMessage.version ?? '';

      if (isSameVersion(catalogedVersion, message.version)) {
        // Same version - overwrite in place
      } else if (isNewerVersion(message.version, catalogedVersion)) {
        console.log('versioning message', message.id);
        // Incoming is strictly newer - version the cataloged one and write the new one at root
        await versionMessage(message.id);
        console.log(chalk.cyan(` - Versioned previous message: ${message.id} (v${catalogedMessage.version})`));
      } else {
        // Incoming is older than (or not confidently newer than) the cataloged version.
        // Leave the cataloged entry alone and point the service's sends/receives at it.
        console.log(
          chalk.yellow(
            ` - Skipping ${message.id} (v${message.version}) - catalog already has a newer version (v${catalogedVersion})`
          )
        );
        message.version = catalogedVersion;
        shouldWriteMessage = false;
      }
    }

    let messagePath = join(servicePath, folder, messageName);

    if (options.writeFilesToRoot) {
      messagePath = message.id;
    }

    // Write the message to the catalog
    if (shouldWriteMessage) {
      await writeMessage(
        {
          ...message,
          badges: messageBadges || message.badges,
          markdown: messageMarkdown,
          ...(options.owners ? { owners: options.owners } : {}),
          ...(messageAttachments ? { attachments: messageAttachments } : {}),
          // only if its defined add it to the sidebar
          ...(sidebarBadgeType === 'HTTP_METHOD' ? { sidebar } : {}),
          ...(isDraft ? { draft: true } : {}),
        },
        { path: options.pathForMessages || messagePath, override: true }
      );
    }

    // If the message send or recieved by the service?
    const group = getMessageGroup(operation, options.groupMessagesBy, groupablePrefixes);
    // Messages the operation triggers (x-eventcatalog-triggers), e.g. a command the API publishes to a queue
    const triggers: NonNullable<Pointer['triggers']> = [];
    // SendsPointer has no `triggers` field, so triggers only apply to received messages
    if (messageAction === 'sends' && operation.triggers?.length) {
      console.warn(
        chalk.yellow(
          `  - x-eventcatalog-triggers: ignored on ${message.id}, triggers are only supported when x-eventcatalog-message-action is 'receives'`
        )
      );
    }
    for (const trigger of messageAction === 'sends' ? [] : operation.triggers || []) {
      const resolved = await findMessageInCatalog(trigger.id, trigger.version);
      if (!resolved) {
        console.warn(
          chalk.yellow(
            `  - x-eventcatalog-triggers: message ${trigger.id}${trigger.version ? ` (v${trigger.version})` : ''} not found in the catalog, skipping. Make sure the generator that produces it runs first.`
          )
        );
        continue;
      }
      triggers.push({
        id: resolved.id,
        version: resolved.version,
        ...(trigger.condition ? { condition: trigger.condition } : {}),
      });
    }

    const pointer: Pointer = {
      id: message.id,
      version: message.version,
      ...(group ? { group } : {}),
      ...(triggers.length > 0 ? { triggers } : {}),
    };

    if (messageAction === 'sends') {
      sends.push(pointer);
    } else {
      receives.push(pointer);
    }

    allGeneratedMessages.push({
      id: message.id,
      version: message.version,
      path: operation.path,
    });

    // Does the message have a request body or responses?
    if (shouldWriteMessage && requestBodiesAndResponses?.requestBody) {
      await addFileToMessage(
        message.id,
        {
          fileName: 'request-body.json',
          content: stringifySchema(requestBodiesAndResponses.requestBody),
        },
        message.version
      );
    }

    if (shouldWriteMessage && requestBodiesAndResponses?.responses) {
      for (const [statusCode, schema] of Object.entries(requestBodiesAndResponses.responses)) {
        await addFileToMessage(
          message.id,
          {
            fileName: `response-${statusCode}.json`,
            content: stringifySchema(schema),
          },
          message.version
        );
      }
    }

    // Add examples to the message if parseExamples is enabled
    if (shouldWriteMessage && parseExamples && operation.operationId) {
      const operationExamples = await getExamplesByOperationId(pathToSpec, operation.operationId, document as any);
      for (const example of operationExamples) {
        await addExampleToMessage(message.id, { content: example.content, fileName: example.fileName }, message.version);
      }
      if (operationExamples.length > 0) {
        console.log(chalk.cyan(` - ${operationExamples.length} example(s) added to message (v${message.version})`));
      }
    }

    console.log(chalk.cyan(` - Message (v${message.version}) created`));
    if (!operation.operationId) {
      console.log(chalk.yellow(`  - OperationId not found for ${operation.method} ${operation.path}, creating one...`));
      console.log(chalk.yellow(`  - Use operationIds to give better unique names for EventCatalog`));
    }
  }
  return { receives, sends, allGeneratedMessages };
};

const encodeJsonPointerToken = (token: string) => token.replace(/~/g, '~0').replace(/\//g, '~1');

/**
 * Map objects in the dereferenced document to JSON pointers so a cycle can be
 * rewritten as a `$ref` (for example `#/components/schemas/Employee`).
 *
 * Named components are recorded first. Dereferencing reuses one object for every
 * `$ref` to a component, so the same schema is also inlined under paths; keeping
 * the component pointer makes the rewritten cycle point back at the component.
 */
const indexComponentPointers = (document: unknown): WeakMap<object, string> => {
  const pointers = new WeakMap<object, string>();
  if (typeof document !== 'object' || document === null) return pointers;

  const components = (document as { components?: unknown }).components;
  if (typeof components === 'object' && components !== null) {
    const sections = Object.entries(components as Record<string, unknown>).sort(([a], [b]) => {
      if (a === 'schemas') return -1;
      if (b === 'schemas') return 1;
      return 0;
    });

    for (const [section, entries] of sections) {
      if (typeof entries !== 'object' || entries === null) continue;
      for (const [name, schema] of Object.entries(entries)) {
        if (typeof schema === 'object' && schema !== null && !pointers.has(schema)) {
          pointers.set(schema, `#/components/${encodeJsonPointerToken(section)}/${encodeJsonPointerToken(name)}`);
        }
      }
    }

    const seen = new WeakSet<object>();
    const visit = (value: unknown, pointer: string) => {
      if (typeof value !== 'object' || value === null || seen.has(value)) return;
      seen.add(value);
      if (!pointers.has(value)) pointers.set(value, pointer);

      if (Array.isArray(value)) {
        value.forEach((item, index) => visit(item, `${pointer}/${index}`));
        return;
      }

      for (const [key, item] of Object.entries(value)) {
        visit(item, `${pointer}/${encodeJsonPointerToken(key)}`);
      }
    };

    for (const [section, entries] of sections) {
      visit(entries, `#/components/${encodeJsonPointerToken(section)}`);
    }
    visit(document, '#');
  }

  return pointers;
};

/**
 * Deep copy that breaks circular references while preserving shared (non-circular)
 * references. A true cycle is replaced with a `$ref` back to the component the
 * object came from. Dereferenced OpenAPI documents also share schema objects that
 * are not cycles (the same schema inlined on several operations and under
 * `components`). Those stay inlined so `saveParsedSpecFile` still writes a fully
 * resolved spec.
 *
 * Ancestors on the current path are tracked rather than every object seen, matching
 * the AsyncAPI generator. Replacing every repeated object with a `$ref` would change
 * documents that have no cycles.
 */
const breakCircularReferences = (
  value: unknown,
  ancestors: WeakSet<object> = new WeakSet(),
  pointers?: WeakMap<object, string>
): unknown => {
  if (typeof value !== 'object' || value === null) return value;

  if (ancestors.has(value)) {
    return { $ref: pointers?.get(value) ?? '#' };
  }

  ancestors.add(value);

  let result: unknown;
  if (Array.isArray(value)) {
    result = value.map((item) => breakCircularReferences(item, ancestors, pointers));
  } else {
    const obj: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      obj[key] = breakCircularReferences(item, ancestors, pointers);
    }
    result = obj;
  }

  ancestors.delete(value);
  return result;
};

const getParsedSpecFile = (service: Service, document: OpenAPI.Document) => {
  const specPath = service.path as string;
  const isSpecFileJSON = specPath.endsWith('.json');
  const acyclicDocument = breakCircularReferences(document, new WeakSet(), indexComponentPointers(document));
  return isSpecFileJSON ? JSON.stringify(acyclicDocument, null, 2) : yaml.dump(acyclicDocument, { noRefs: true });
};

const getRawSpecFile = async (service: Service) => {
  const specPath = service.path as string;
  if (specPath.startsWith('http')) {
    const fetchOptions: RequestInit = { method: 'GET' };
    if (service.headers && Object.keys(service.headers).length > 0) {
      fetchOptions.headers = service.headers;
    }
    const file = await fetch(specPath, fetchOptions);
    if (!file.ok) {
      throw new Error(`Failed to fetch file: ${specPath}, status: ${file.status}`);
    }
    return await file.text();
  }
  return await readFile(specPath, 'utf8');
};
