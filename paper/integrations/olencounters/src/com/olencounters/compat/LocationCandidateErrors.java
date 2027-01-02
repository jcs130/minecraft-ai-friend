package com.olencounters.compat;

import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;

/**
 * Classifies expected location-search flow-control exceptions in OlEncounters' LocationFinder
 * so chunk-budget exhaustion and ungenerated-chunk rejections are counted under their dedicated
 * RejectionReason without logging false "First unexpected location-candidate error" stack traces.
 */
public final class LocationCandidateErrors {
    private static final String CHUNK_BUDGET = "com.olencounters.location.LocationFinder$ChunkBudgetExceededException";
    private static final String UNGENERATED = "com.olencounters.location.LocationFinder$UngeneratedChunkException";
    private static final int MAX_UNWRAP_DEPTH = 8;

    private LocationCandidateErrors() {}

    public static Throwable unwrap(Throwable error) {
        Throwable cursor = error;
        for (int depth = 0; depth < MAX_UNWRAP_DEPTH
                && (cursor instanceof CompletionException || cursor instanceof ExecutionException)
                && cursor.getCause() != null && cursor.getCause() != cursor; depth++) {
            cursor = cursor.getCause();
        }
        return cursor;
    }

    public static boolean isChunkBudget(Throwable error) {
        Throwable root = unwrap(error);
        return root != null && CHUNK_BUDGET.equals(root.getClass().getName());
    }

    public static boolean isUngenerated(Throwable error) {
        Throwable root = unwrap(error);
        return root != null && UNGENERATED.equals(root.getClass().getName());
    }
}
