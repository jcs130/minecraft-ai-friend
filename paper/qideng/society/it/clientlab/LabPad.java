package city.qideng.lab;

/** Optional smoke fixture, never on the server or the normal render-test classpath. */
interface LabPad {
    default void tick() {}
    default void close() {}
    default void connect() { throw new IllegalStateException("controller fixture missing"); }
    default void press(String key) { throw new IllegalStateException("controller fixture missing"); }
    static LabPad fixture() {
        if(!Boolean.getBoolean("lab.controller")) return new LabPad(){};
        try { return (LabPad)Class.forName("city.qideng.lab.TestGamepad").getConstructor().newInstance(); }
        catch(ReflectiveOperationException e) { throw new IllegalStateException(e); }
    }
}
