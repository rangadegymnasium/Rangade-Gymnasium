export type WorkoutSetDraft = {
  clientId: string;
  exerciseId: number;
  loggedAt: string;
  setIndex: number;
  weight: number;
  reps: number;
  durationSeconds?: number;
  rpe?: number;
  note?: string;
};

export type WorkoutDraft = {
  clientId: string;
  name?: string;
  startedAt: string;
  finishedAt: string;
  sets: WorkoutSetDraft[];
};

export type ExerciseCacheEntry = {
  id: number;
  slug: string;
  name: string;
  muscleGroup: number;
};

export type HistoryCursor = { loggedAt: string; id: number } | null;

export interface WorkoutSyncStore {
  putPendingWorkout(workout: WorkoutDraft): Promise<void>;
  pendingWorkouts(): Promise<WorkoutDraft[]>;
  markSynced(clientId: string): Promise<void>;
  cacheExercises(entries: ExerciseCacheEntry[]): Promise<void>;
  cachedExercises(): Promise<ExerciseCacheEntry[]>;
  cacheRecentHistory(entries: unknown[]): Promise<void>;
  cachedRecentHistory(): Promise<unknown[]>;
}

export interface WorkoutSyncTransport {
  syncWorkout(workout: WorkoutDraft): Promise<unknown>;
}

export class WorkoutSyncService {
  constructor(
    private readonly store: WorkoutSyncStore,
    private readonly transport: WorkoutSyncTransport,
  ) {}

  async finishWorkout(workout: WorkoutDraft): Promise<void> {
    await this.store.putPendingWorkout(workout);
    await this.flush();
  }

  async flush(): Promise<void> {
    const pending = await this.store.pendingWorkouts();
    for (const workout of pending) {
      await this.transport.syncWorkout(workout);
      await this.store.markSynced(workout.clientId);
    }
  }

  async cacheStaticExercises(entries: ExerciseCacheEntry[]): Promise<void> {
    await this.store.cacheExercises(entries);
  }

  async loadCachedExercises(): Promise<ExerciseCacheEntry[]> {
    return this.store.cachedExercises();
  }
}

export class IndexedDbWorkoutStore implements WorkoutSyncStore {
  private readonly dbPromise: Promise<IDBDatabase>;

  constructor(dbName = "rangade-workout-offline") {
    this.dbPromise = this.open(dbName);
  }

  private open(dbName: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("pending_workouts")) {
          db.createObjectStore("pending_workouts", { keyPath: "clientId" });
        }
        if (!db.objectStoreNames.contains("cache_exercises")) {
          db.createObjectStore("cache_exercises", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("cache_history")) {
          db.createObjectStore("cache_history", { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async putPendingWorkout(workout: WorkoutDraft): Promise<void> {
    await this.write("pending_workouts", "readwrite", (store) => store.put(workout));
  }

  async pendingWorkouts(): Promise<WorkoutDraft[]> {
    return this.readAll<WorkoutDraft>("pending_workouts");
  }

  async markSynced(clientId: string): Promise<void> {
    await this.write("pending_workouts", "readwrite", (store) => store.delete(clientId));
  }

  async cacheExercises(entries: ExerciseCacheEntry[]): Promise<void> {
    await this.write("cache_exercises", "readwrite", (store) => {
      store.clear();
      for (const entry of entries) store.put(entry);
    });
  }

  async cachedExercises(): Promise<ExerciseCacheEntry[]> {
    return this.readAll<ExerciseCacheEntry>("cache_exercises");
  }

  async cacheRecentHistory(entries: unknown[]): Promise<void> {
    await this.write("cache_history", "readwrite", (store) => {
      store.clear();
      for (const entry of entries) store.put(entry);
    });
  }

  async cachedRecentHistory(): Promise<unknown[]> {
    return this.readAll<unknown>("cache_history");
  }

  private async readAll<T>(storeName: string): Promise<T[]> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () => reject(request.error);
    });
  }

  private async write(
    storeName: string,
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => unknown,
  ): Promise<void> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      operation(tx.objectStore(storeName));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
}

export const exerciseCatalogCacheFreshForMs = 24 * 60 * 60 * 1000;
