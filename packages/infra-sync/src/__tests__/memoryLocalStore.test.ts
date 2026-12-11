import { MemoryLocalStore } from "../memory-local-store";
import { runLocalStoreContract } from "../testing";

runLocalStoreContract(async () => new MemoryLocalStore());
