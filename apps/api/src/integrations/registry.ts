import { AppError } from "../middleware/error-handler.js";
import type {
  ConnectorAuthType,
  ConnectorCapability,
  ConnectorOAuthScopeNotes,
  IntegrationConnector,
} from "./types.js";

export interface ConnectorCatalogItemDto {
  id: string;
  displayName: string;
  description: string;
  authType: ConnectorAuthType;
  supportedCapabilities: readonly ConnectorCapability[];
  supportedResourceTypes: readonly string[];
  supportedMimeTypes: readonly string[];
  oauthScopeNotes?: ConnectorOAuthScopeNotes;
  implementedInRuntime: boolean;
}

export class ConnectorRegistry {
  private readonly connectors = new Map<string, IntegrationConnector>();

  register<TConfig extends Record<string, unknown>>(
    connector: IntegrationConnector<TConfig>,
  ): void {
    const id = connector.descriptor.id.trim().toLowerCase();
    if (!id) {
      throw new Error("Connector descriptor id must not be empty");
    }
    if (this.connectors.has(id)) {
      throw new Error(`Connector '${id}' is already registered`);
    }
    this.connectors.set(id, connector);
  }

  get(connectorType: string): IntegrationConnector | null {
    return this.connectors.get(connectorType.trim().toLowerCase()) ?? null;
  }

  require(connectorType: string): IntegrationConnector {
    const connector = this.get(connectorType);
    if (!connector) {
      throw new AppError(
        400,
        "UNSUPPORTED_CONNECTOR_TYPE",
        `Connector type '${connectorType}' is not registered`,
      );
    }
    return connector;
  }

  listDescriptors(): ConnectorCatalogItemDto[] {
    return Array.from(this.connectors.values()).map((c) => ({
      id: c.descriptor.id,
      displayName: c.descriptor.displayName,
      description: c.descriptor.description,
      authType: c.descriptor.authType,
      supportedCapabilities: c.descriptor.supportedCapabilities,
      supportedResourceTypes: c.descriptor.supportedResourceTypes,
      supportedMimeTypes: c.descriptor.supportedMimeTypes,
      ...(c.descriptor.oauthScopeNotes ? { oauthScopeNotes: c.descriptor.oauthScopeNotes } : {}),
      implementedInRuntime: c.descriptor.implementedInRuntime,
    }));
  }

  validateConfig(connectorType: string, rawConfig: unknown): Record<string, unknown> {
    const connector = this.require(connectorType);
    const parsed = connector.descriptor.configSchema.safeParse(rawConfig ?? {});
    if (!parsed.success) {
      throw new AppError(
        400,
        "INVALID_CONNECTOR_CONFIG",
        "Connector configuration failed validation",
      );
    }
    return parsed.data;
  }
}
