import type { ITodoRepository } from "@rumik/domain/repositories";
import type { UpdateTodo, TodoBase } from "@rumik/domain/schemas";

export async function updateTodo(
  repository: ITodoRepository,
  id: string,
  userId: string,
  data: UpdateTodo,
): Promise<TodoBase | null> {
  return repository.update(id, userId, data);
}
