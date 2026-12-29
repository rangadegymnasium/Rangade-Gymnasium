import { describe, expect, it } from "vitest";
import { WorkoutSyncService, type WorkoutDraft, type WorkoutSyncStore } from "./workout-sync";

class MemoryStore implements WorkoutSyncStore {
  pending: WorkoutDraft[] = [];

  async putPendingWorkout(workout: WorkoutDraft) {
    this.pending.push(workout);
  }

  async pendingWorkouts() {
    return [...this.pending];
  }

  async markSynced(clientId: string) {
    this.pending = this.pending.filter((workout) => workout.clientId !== clientId);
  }

  async cacheExercises() {}
  async cachedExercises() { return []; }
  async cacheRecentHistory() {}
  async cachedRecentHistory() { return []; }
}

describe("WorkoutSyncService", () => {
  it("uploads a finished workout once and removes it from the pending queue", async () => {
    const store = new MemoryStore();
    const uploads: WorkoutDraft[] = [];
    const service = new WorkoutSyncService(store, {
      async syncWorkout(workout) {
        uploads.push(workout);
      },
    });
    const workout: WorkoutDraft = {
      clientId: "workout-1",
      startedAt: "2026-12-29T07:00:00Z",
      finishedAt: "2026-12-29T08:00:00Z",
      sets: [{
        clientId: "set-1",
        exerciseId: 1,
        loggedAt: "2026-12-29T07:30:00Z",
        setIndex: 1,
        weight: 60,
        reps: 10,
      }],
    };

    await service.finishWorkout(workout);

    expect(uploads).toEqual([workout]);
    expect(store.pending).toEqual([]);
  });

  it("keeps the workout queued when upload fails", async () => {
    const store = new MemoryStore();
    const service = new WorkoutSyncService(store, {
      async syncWorkout() {
        throw new Error("offline");
      },
    });
    const workout: WorkoutDraft = {
      clientId: "workout-2",
      startedAt: "2026-12-29T07:00:00Z",
      finishedAt: "2026-12-29T08:00:00Z",
      sets: [],
    };

    await expect(service.finishWorkout(workout)).rejects.toThrow("offline");
    expect(store.pending).toEqual([workout]);
  });
});
