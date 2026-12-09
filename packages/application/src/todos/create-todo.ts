import type { ITodoRepository } from "@rumik/domain/repositories";
import type { CreateTodo, TodoBase } from "@rumik/domain/schemas";

export async function createTodo(
  repository: ITodoRepository,
  data: CreateTodo,
  userId: string,
): Promise<TodoBase> {
  return repository.create({ ...data, userId });
}
