import { OpenAPI } from 'openapi-types';
import { getSchemasByOperationId } from './openapi';
import {
  Message,
  MessageIdConfig,
  OpenAPIHeader,
  OpenAPIOperation,
  OpenAPIParameter,
  OpenAPIResponseDetails,
  Operation,
} from '../types';
import slugify from 'slugify';
import type { HTTP_METHOD } from '../index';

const markdownForParameters = (parameters: OpenAPIParameter[]) => {
  let markdown = '### Parameters\n';

  for (const parameter of parameters) {
    markdown += `- **${parameter.name}** (${parameter.in})`;
    if (parameter.required) {
      markdown += ' (required)';
    }
    if (parameter.description) {
      markdown += `: ${escapeSpecialCharactersThatBreakMarkdown(parameter.description)}`;
    }
    markdown += '\n';
  }

  return markdown;
};

const markdownForResponseHeaders = (headers: { [name: string]: OpenAPIHeader }) => {
  let markdown = '\n**Headers**\n';

  for (const [name, header] of Object.entries(headers)) {
    markdown += `- **${name}**`;
    if (header?.schema?.type) {
      markdown += ` (${header.schema.type})`;
    }
    if (header?.required) {
      markdown += ' (required)';
    }
    if (header?.description) {
      markdown += `: ${escapeSpecialCharactersThatBreakMarkdown(header.description)}`;
    }
    markdown += '\n';
  }

  return markdown + '\n';
};

export const markdownForResponses = (openAPIOperation: OpenAPIOperation) => {
  let markdown = '### Responses\n\n';

  const getStatusCodeColor = (code: string) => {
    const firstDigit = code[0];
    switch (firstDigit) {
      case '2':
        return 'green';
      case '4':
        return 'orange';
      case '5':
        return 'red';
      default:
        return 'gray';
    }
  };

  const bodies = (openAPIOperation.responses || {}) as Record<string, any>;
  // Fall back to the body map when response details are not available
  const details: Record<string, OpenAPIResponseDetails> =
    openAPIOperation.responseDetails || Object.fromEntries(Object.keys(bodies).map((code) => [code, {}]));

  for (const [statusCode, detail] of Object.entries(details)) {
    const content = bodies[statusCode];
    const color = getStatusCodeColor(statusCode);
    const statusText =
      {
        '200': 'OK',
        '201': 'Created',
        '202': 'Accepted',
        '204': 'No Content',
        '301': 'Moved Permanently',
        '302': 'Found',
        '304': 'Not Modified',
        '400': 'Bad Request',
        '401': 'Unauthorized',
        '403': 'Forbidden',
        '404': 'Not Found',
        '405': 'Method Not Allowed',
        '409': 'Conflict',
        '422': 'Unprocessable Entity',
        '429': 'Too Many Requests',
        '500': 'Internal Server Error',
        '502': 'Bad Gateway',
        '503': 'Service Unavailable',
        '504': 'Gateway Timeout',
      }[statusCode] || '';

    markdown += `#### <span className="text-${color}-500">${statusCode}${statusText ? ` ${statusText}` : ''}</span>\n`;

    // Add description if available (prefer the response description, fall back to the body schema description)
    const description = detail.description || content?.description;
    if (description) {
      markdown += `${escapeSpecialCharactersThatBreakMarkdown(description)}\n`;
    }

    if (detail.headers) {
      markdown += markdownForResponseHeaders(detail.headers);
    }

    // Add schema viewer or JSON content, only when the response declares a body
    if (!content) {
      markdown += '\n';
    } else if (content.isSchema) {
      markdown += `<SchemaViewer file="response-${statusCode}.json" maxHeight="500" id="response-${statusCode}" />\n\n`;
    } else {
      markdown += `\`\`\`json\n${JSON.stringify(content, null, 2)}\n\`\`\`\n\n`;
    }
  }

  return markdown;
};

export const defaultMarkdown = (message: Operation, openAPIOperation: OpenAPIOperation = {}) => {
  return `
${
  message.description
    ? `
## Overview
${escapeSpecialCharactersThatBreakMarkdown(message.description)}
`
    : ''
}

${
  message.externalDocs
    ? `
## External documentation
- [${message.externalDocs.description}](${message.externalDocs.url})
`
    : ''
}

## ${message.method.toUpperCase()} \`(${message.path})\`

${openAPIOperation.parameters && openAPIOperation.parameters.length > 0 ? markdownForParameters(openAPIOperation.parameters) : ''}

${
  openAPIOperation.requestBody
    ? `
### Request Body
<SchemaViewer file="request-body.json" maxHeight="500" id="request-body" />
`
    : ''
}

${markdownForResponses(openAPIOperation)}

## Architecture

<NodeGraph />

`;
};

export const escapeSpecialCharactersThatBreakMarkdown = (text: string) => {
  // find code blocks (fenced and inline), and don't escape the characters within them, but escape the rest
  const codeBlockRegex = /```[\s\S]*?```|`[^`\n]*`/g;
  const codeBlocks: string[] = [];
  const placeholders: string[] = [];

  // Replace code blocks with placeholders and store them
  let processedText = text.replace(codeBlockRegex, (match, index) => {
    const placeholder = `__CODE_BLOCK_${index}__`;
    codeBlocks.push(match);
    placeholders.push(placeholder);
    return placeholder;
  });

  // Escape characters that MDX would parse as JSX expressions ({}) or tags (<) outside of code blocks
  processedText = processedText.replace(/{/g, '\\{').replace(/}/g, '\\}').replace(/</g, '\\<');

  // Restore code blocks with their original curly braces
  placeholders.forEach((placeholder, index) => {
    processedText = processedText.replace(placeholder, codeBlocks[index]);
  });

  return processedText;
};

export const getSummary = (message: Operation) => {
  const messageSummary = message.summary ? message.summary : '';
  const messageDescription = message.description ? message.description : '';

  let eventCatalogMessageSummary = messageSummary;

  if (!eventCatalogMessageSummary) {
    eventCatalogMessageSummary = messageDescription && messageDescription.length < 150 ? messageDescription : '';
  }

  return escapeSpecialCharactersThatBreakMarkdown(eventCatalogMessageSummary);
};

// The HTTP methods EventCatalog accepts in a message's `operation.method`
const OPERATION_METHODS: readonly string[] = [
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS',
  'QUERY',
] satisfies HTTP_METHOD[];
const isOperationMethod = (method: string): method is HTTP_METHOD => OPERATION_METHODS.includes(method);

export const buildMessage = async (
  pathToFile: string,
  document: OpenAPI.Document,
  operation: Operation,
  generateMarkdown?: ({}: { operation: Operation; markdown: string }) => string,
  messageIdConfig?: MessageIdConfig,
  serviceId?: string,
  serviceVersion?: string
) => {
  // Pass the document to avoid re-parsing (needed for authenticated URLs)
  // When operationId is missing, fall back to path+method so each operation gets its own schemas
  const requestBodiesAndResponses = await getSchemasByOperationId(pathToFile, operation.operationId, document as any, {
    path: operation.path,
    method: operation.method,
  });
  const extensions = operation.extensions || {};

  const operationTags = operation.tags.map((badge) => ({
    content: `tag:${badge}`,
    textColor: 'blue',
    backgroundColor: 'blue',
  }));

  const badges = [{ content: operation.method.toUpperCase(), textColor: 'blue', backgroundColor: 'blue' }, ...operationTags];

  const apiName = slugify(document.info.title, { lower: true });
  const path = operation.path.replace(/\//, '').replace(/\//g, '_');
  let uniqueIdentifier = operation.operationId || `${apiName}_${operation.method}`;

  if (!operation.operationId && path) {
    uniqueIdentifier = uniqueIdentifier.concat(`_${path}`);
  }

  const httpVerb = operation.method.toUpperCase() || '';
  const generatedMarkdownForMessage = defaultMarkdown(operation, requestBodiesAndResponses);

  if (messageIdConfig?.prefix) {
    const separator = messageIdConfig.separator || '-';
    uniqueIdentifier = [messageIdConfig.prefix, uniqueIdentifier].join(separator);
  }

  // Put this before the prefixWithServiceId check so that the folder name is the same as the id
  const messageName = extensions['x-eventcatalog-message-id'] || uniqueIdentifier;
  const messageVersion = extensions['x-eventcatalog-message-version'] || serviceVersion || document.info.version;

  if (messageIdConfig?.prefixWithServiceId) {
    const separator = messageIdConfig.separator || '-';
    uniqueIdentifier = [serviceId, uniqueIdentifier].join(separator);
  }

  // Build the operation frontmatter (method, path, statusCodes)
  const operationMethod = operation.method.toUpperCase();
  let operationFrontmatter: { method?: HTTP_METHOD; path?: string; statusCodes?: string[] } | undefined;

  if (isOperationMethod(operationMethod)) {
    // Use every declared response (not just those with a body) so bodyless responses like 416 are included
    const statusCodes = Object.keys(requestBodiesAndResponses?.responseDetails || {}).filter((code) => code !== 'default');

    operationFrontmatter = {
      method: operationMethod,
      path: operation.path,
      ...(statusCodes.length > 0 ? { statusCodes } : {}),
    };
  }

  return {
    id: extensions['x-eventcatalog-message-id'] || uniqueIdentifier,
    version: messageVersion,
    name: extensions['x-eventcatalog-message-name'] || messageName,
    summary: getSummary(operation),
    markdown: generateMarkdown
      ? generateMarkdown({ operation, markdown: generatedMarkdownForMessage })
      : generatedMarkdownForMessage,
    schemaPath: requestBodiesAndResponses?.requestBody ? 'request-body.json' : '',
    badges,
    requestBodiesAndResponses,
    sidebar: {
      badge: httpVerb,
    },
    messageName,
    ...(extensions['x-eventcatalog-draft'] ? { draft: true } : {}),
    ...(operation.deprecated ? { deprecated: operation.deprecated } : {}),
    ...(operationFrontmatter ? { operation: operationFrontmatter } : {}),
  };
};
