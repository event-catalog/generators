import { OpenAPIV3_1, OpenAPI } from 'openapi-types';

export type Domain = {
  id: string;
  name: string;
  version: string;
  owners?: string[];
  generateMarkdown?: ({}: { domain: Domain; markdown: string }) => string;
  draft?: boolean;
};

export type OperationTrigger = {
  id: string;
  version?: string;
  condition?: string;
};

export type Pointer = {
  id: string;
  version?: string;
  group?: string;
  triggers?: { id: string; version?: string; condition?: string }[];
};

export type RouteFilter = {
  path?: string | string[];
  prefix?: string | string[];
  suffix?: string | string[];
  match?: string | string[];
};

export type ConsumerService = {
  id: string;
  version?: string;
  routes?: RouteFilter[];
};

export type Service = {
  id: string;
  version?: string;
  name?: string;
  summary?: string;
  path: string | string[];
  owners?: string[];
  setMessageOwnersToServiceOwners?: boolean;
  draft?: boolean;
  writesTo?: Pointer[];
  readsFrom?: Pointer[];
  generateMarkdown?: ({}: { service: Service; document: OpenAPI.Document; markdown: string }) => string;
  headers?: Record<string, string>;
  consumers?: ConsumerService[];
};

export type MessageIdConfig = {
  prefix?: string;
  separator?: string;
  prefixWithServiceId?: boolean;
};

export type Message = {
  generateMarkdown?: ({}: { operation: Operation; markdown: string }) => string;
  id?: MessageIdConfig;
};

export type Operation = {
  path: string;
  method: string;
  operationId: string;
  summary?: string;
  description?: string;
  type: string;
  action: string;
  triggers?: OperationTrigger[];
  externalDocs?: OpenAPIV3_1.ExternalDocumentationObject;
  tags: string[];
  extensions?: {
    [key: string]: any;
  };
  deprecated?:
    | boolean
    | {
        date?: string;
        message?: string;
      };
};

export interface OpenAPIParameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: any;
  description?: string;
}

export interface OpenAPIMediaType {
  schema?: any;
  example?: any;
  examples?: { [name: string]: { summary?: string; value: any } };
}

export interface OpenAPIHeader {
  description?: string;
  required?: boolean;
  schema?: any;
}

export interface OpenAPIResponseDetails {
  description?: string;
  headers?: { [name: string]: OpenAPIHeader };
}

export interface OpenAPIOperation {
  operationId?: string;
  parameters?: OpenAPIParameter[];
  requestBody?: {
    content?: {
      [contentType: string]: OpenAPIMediaType;
    };
  };
  responses?: {
    [statusCode: string]: {
      isSchema?: boolean;
      description?: string;
      headers?: { [name: string]: OpenAPIHeader };
      content?: {
        [contentType: string]: OpenAPIMediaType;
      };
    };
  };
  // Every response declared on the operation (including bodyless ones), keyed by status code in spec order
  responseDetails?: { [statusCode: string]: OpenAPIResponseDetails };
}

export interface OpenAPIPathItem {
  [method: string]: OpenAPIOperation;
}

export interface OpenAPIPaths {
  [path: string]: OpenAPIPathItem;
}

export interface OpenAPIDocument {
  paths: OpenAPIPaths;
}
