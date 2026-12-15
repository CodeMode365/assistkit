import { describe, it } from "vitest";
import { InMemoryStore } from "@assistkit/server";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";

conversationStoreContract("InMemoryStore", { describe, it }, () => new InMemoryStore());
memoryStoreContract("InMemoryStore", { describe, it }, () => new InMemoryStore());
