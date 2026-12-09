import type { ITodoRepository } from "@rumik/domain/repositories";
import type { TodoBase } from "@rumik/domain/schemas";

export async function getTodo(
  repository: ITodoRepository,
  id: string,
  userId: string,
): Promise<TodoBase | null> {
  return repository.findById(id, userId);
}
