import SwaggerParser from '@apidevtools/swagger-parser';
import { OpenAPIDocument, OpenAPIOperation, OpenAPIParameter, OpenAPIResponseDetails, Operation, OperationTrigger } from '../types';
import { HTTP_METHOD, HTTP_METHOD_TO_MESSAGE_TYPE } from '../index';
const DEFAULT_MESSAGE_TYPE = 'query';

const getErrorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

const isOpenAPI31LicenseNameOnly = (api: any) => {
  const license = api?.info?.license;

  return (
    typeof api?.openapi === 'string' &&
    api.openapi.startsWith('3.1.') &&
    license &&
    typeof license.name === 'string' &&
    !license.identifier &&
    !license.url
  );
};

const isLicenseNameOnlyValidationError = (error: unknown) => {
  const message = getErrorMessage(error);

  return (
    message.includes('#/info/license') &&
    message.includes("must have required property 'identifier'") &&
    message.includes("must have required property 'url'") &&
    message.includes('must match exactly one schema in oneOf')
  );
};

export async function validateAndDereferenceOpenAPI(api: string | any) {
  try {
    await SwaggerParser.validate(api);
  } catch (error) {
    const parsed = await SwaggerParser.parse(api);
    if (!isLicenseNameOnlyValidationError(error) || !isOpenAPI31LicenseNameOnly(parsed)) {
      throw error;
    }
  }

  return SwaggerParser.dereference(api);
}

export async function getSchemasByOperationId(
  filePath: string,
  operationId: string | undefined,
  parsedDocument?: OpenAPIDocument,
  fallback?: { path: string; method: string }
): Promise<OpenAPIOperation | undefined> {
  try {
    // Use pre-parsed document if provided, otherwise parse from file
    const api = parsedDocument || ((await SwaggerParser.dereference(filePath)) as OpenAPIDocument);
    const schemas: {
      parameters: OpenAPIParameter[];
      requestBody: any;
      responses: { [statusCode: string]: any };
      responseDetails: { [statusCode: string]: OpenAPIResponseDetails };
    } = {
      parameters: [],
      requestBody: null,
      responses: {},
      responseDetails: {},
    };

    // Iterate through paths and operations
    for (const [path, pathItem] of Object.entries(api.paths)) {
      for (const [method, operation] of Object.entries(pathItem)) {
        // Cast operation to OpenAPIOperation type
        const typedOperation = operation as OpenAPIOperation;

        const matchesById = operationId !== undefined && typedOperation.operationId === operationId;
        const matchesByPathAndMethod =
          operationId === undefined &&
          fallback !== undefined &&
          path === fallback.path &&
          method.toLowerCase() === fallback.method.toLowerCase();

        if (matchesById || matchesByPathAndMethod) {
          // Extract query parameters
          if (typedOperation.parameters) {
            schemas.parameters = typedOperation.parameters;
          }

          // Extract request body schema
          if (typedOperation.requestBody && typedOperation.requestBody.content) {
            const contentType = Object.keys(typedOperation.requestBody.content)[0];
            if (contentType) {
              schemas.requestBody = typedOperation.requestBody.content[contentType].schema;
            }
          }

          // Extract response schemas (clone to avoid mutating the original document)
          if (typedOperation.responses) {
            for (const [statusCode, response] of Object.entries(typedOperation.responses)) {
              // Record every declared response, even when it has no body (e.g. a 416 with only headers)
              schemas.responseDetails[statusCode] = {
                ...(response.description ? { description: response.description } : {}),
                ...(response.headers && Object.keys(response.headers).length > 0 ? { headers: response.headers } : {}),
              };

              if (response.content) {
                const contentType = Object.keys(response.content)[0];
                if (contentType) {
                  const schemaOrContent = response.content[contentType].schema || response.content[contentType];
                  schemas.responses[statusCode] = { ...schemaOrContent };
                  schemas.responses[statusCode].isSchema = !!response.content[contentType].schema;
                }
              }
            }
          }

          return schemas;
        }
      }
    }

    const identifier = operationId ?? (fallback ? `${fallback.method.toUpperCase()} ${fallback.path}` : 'unknown');
    throw new Error(`Operation with ID "${identifier}" not found.`);
  } catch (error) {
    console.error('Error parsing OpenAPI file or finding operation:', error);
    return;
  }
}

export async function getExamplesByOperationId(
  filePath: string,
  operationId: string,
  parsedDocument?: OpenAPIDocument
): Promise<{ fileName: string; content: string }[]> {
  const api = parsedDocument || ((await SwaggerParser.dereference(filePath)) as OpenAPIDocument);
  const examples: { fileName: string; content: string }[] = [];

  for (const [, pathItem] of Object.entries(api.paths)) {
    for (const [, operation] of Object.entries(pathItem)) {
      const typedOperation = operation as OpenAPIOperation;
      if (typedOperation.operationId !== operationId) continue;

      // Extract request body examples
      if (typedOperation.requestBody?.content) {
        const contentType = Object.keys(typedOperation.requestBody.content)[0];
        if (contentType) {
          const mediaType = typedOperation.requestBody.content[contentType];

          // Single example
          if (mediaType.example) {
            examples.push({ fileName: 'example.json', content: JSON.stringify(mediaType.example, null, 2) });
          }

          // Named examples
          if (mediaType.examples) {
            for (const [name, exampleObj] of Object.entries(mediaType.examples as Record<string, any>)) {
              if (exampleObj.value) {
                examples.push({ fileName: `${name}.json`, content: JSON.stringify(exampleObj.value, null, 2) });
              }
            }
          }
        }
      }

      // Extract response examples
      if (typedOperation.responses) {
        for (const [statusCode, response] of Object.entries(typedOperation.responses)) {
          if (response.content) {
            const contentType = Object.keys(response.content)[0];
            if (contentType) {
              const mediaType = response.content[contentType];

              if (mediaType.example) {
                examples.push({ fileName: `response-${statusCode}.json`, content: JSON.stringify(mediaType.example, null, 2) });
              }

              if (mediaType.examples) {
                for (const [name, exampleObj] of Object.entries(mediaType.examples as Record<string, any>)) {
                  if (exampleObj.value) {
                    examples.push({
                      fileName: `response-${statusCode}-${name}.json`,
                      content: JSON.stringify(exampleObj.value, null, 2),
                    });
                  }
                }
              }
            }
          }
        }
      }

      return examples;
    }
  }

  return examples;
}

function getDeprecatedValues(openAPIOperation: any) {
  const deprecatedDate = openAPIOperation['x-eventcatalog-deprecated-date'] || null;
  const deprecatedMessage = openAPIOperation['x-eventcatalog-deprecated-message'] || null;
  const isNativeDeprecated = openAPIOperation.deprecated;
  let deprecated = isNativeDeprecated;

  if (deprecatedDate) {
    deprecated = {
      date: deprecatedDate,
      message: deprecatedMessage,
    };
  }

  return deprecated;
}

/**
 * Parses the `x-eventcatalog-triggers` extension: messages (by id and optional version and condition) that the
 * operation triggers, e.g. a command the API publishes to a queue after receiving the operation.
 * Accepts `{ id, version?, condition? }` objects or plain id strings.
 */
const getTriggersValues = (value: unknown): OperationTrigger[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === 'string' ? { id: entry } : entry))
    .filter((entry): entry is OperationTrigger => !!entry && typeof entry.id === 'string' && entry.id.length > 0)
    .map(({ id, version, condition }) => ({
      id,
      ...(version ? { version: String(version) } : {}),
      ...(condition ? { condition: String(condition) } : {}),
    }));
};

export async function getOperationsByType(
  openApiPath: string,
  httpMethodsToMessages?: HTTP_METHOD_TO_MESSAGE_TYPE,
  parsedDocument?: any
) {
  try {
    // Use pre-parsed document if provided, otherwise parse from file
    const api = parsedDocument || (await validateAndDereferenceOpenAPI(openApiPath));

    const operations = [];

    // Iterate through paths
    for (const path in api.paths) {
      const pathItem = api.paths[path];

      // Iterate through each HTTP method in the path
      for (const method in pathItem) {
        // @ts-ignore
        const openAPIOperation = pathItem[method];

        const defaultMessageType = httpMethodsToMessages?.[method.toUpperCase() as HTTP_METHOD] || DEFAULT_MESSAGE_TYPE;

        const deprecated = getDeprecatedValues(openAPIOperation);

        // Check if the x-eventcatalog-message-type field is set
        const messageType = openAPIOperation['x-eventcatalog-message-type'] || defaultMessageType;

        const messageAction = openAPIOperation['x-eventcatalog-message-action'] === 'sends' ? 'sends' : 'receives';
        const extensions = Object.keys(openAPIOperation).reduce((acc: { [key: string]: any }, key) => {
          if (key.startsWith('x-eventcatalog-')) {
            acc[key] = openAPIOperation[key];
          }
          return acc;
        }, {});

        const triggers = getTriggersValues(openAPIOperation['x-eventcatalog-triggers']);

        const operation = {
          path: path,
          method: method.toUpperCase(),
          operationId: openAPIOperation.operationId,
          externalDocs: openAPIOperation.externalDocs,
          type: messageType,
          action: messageAction,
          description: openAPIOperation.description,
          summary: openAPIOperation.summary,
          tags: openAPIOperation.tags || [],
          extensions,
          ...(triggers.length > 0 ? { triggers } : {}),
          ...(deprecated ? { deprecated } : {}),
        } as Operation;

        operations.push(operation);
      }
    }

    return operations;
  } catch (err) {
    console.error('Error parsing OpenAPI document:', err);
    return [];
  }
}
