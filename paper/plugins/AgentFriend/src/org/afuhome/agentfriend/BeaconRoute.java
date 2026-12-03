package org.afuhome.agentfriend;

import java.util.List;
import java.util.Optional;

/** Ground waypoints for one leg of the Lost Beacon chapter. */
record BeaconRoute(List<BeaconExpedition.Point> points) {
    private static final double MAX_STEP = 12;
    private static final double MAX_OFFSET = 4;
    private static final double ARRIVAL = 1.25;

    BeaconRoute {
        points = List.copyOf(points);
        if (points.size() < 2 || points.size() > 64) {
            throw new IllegalArgumentException("invalid_beacon_route_length");
        }
        for (int i = 1; i < points.size(); i++) {
            var from = points.get(i - 1);
            var to = points.get(i);
            double length = Math.hypot((double) to.x() - from.x(), (double) to.z() - from.z());
            if (from.y() != to.y() || length == 0 || length > MAX_STEP) {
                throw new IllegalArgumentException("invalid_beacon_route_step");
            }
        }
    }

    Optional<BeaconExpedition.Point> next(double x, double y, double z) {
        if (Math.abs(y - points.getFirst().y()) > ARRIVAL) return Optional.empty();
        double nearest = MAX_OFFSET * MAX_OFFSET;
        int nextIndex = -1;
        for (int i = 1; i < points.size(); i++) {
            var from = points.get(i - 1);
            var to = points.get(i);
            double px = x - (from.x() + .5), pz = z - (from.z() + .5);
            double dx = (double) to.x() - from.x(), dz = (double) to.z() - from.z();
            double progress = Math.clamp((px * dx + pz * dz) / (dx * dx + dz * dz), 0, 1);
            double offX = px - progress * dx, offZ = pz - progress * dz;
            double distance = offX * offX + offZ * offZ;
            if (distance <= nearest) {
                nearest = distance;
                nextIndex = i;
            }
        }
        if (nextIndex < 0) return Optional.empty();
        var next = points.get(nextIndex);
        if (Math.hypot(x - (next.x() + .5), z - (next.z() + .5)) <= ARRIVAL) {
            return nextIndex + 1 < points.size() ? Optional.of(points.get(nextIndex + 1)) : Optional.empty();
        }
        return Optional.of(next);
    }
}
