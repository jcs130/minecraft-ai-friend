package qiandeng.folkways.protection;

final class Site {
    static final String LEVEL = "qiandengji:folkways_settlement";

    private Site() {}

    static boolean workCell(int x, int y, int z) {
        return x >= -11 && x <= 11 && y >= 63 && y <= 73 && z >= -11 && z <= 11;
    }

    static boolean chest(int x, int y, int z) {
        return x == 0 && y == 64 && z == 4;
    }

    static boolean workbench(int x, int y, int z) {
        return x == 7 && y == 64 && z == 2;
    }

    static boolean furnace(int x, int y, int z) {
        return x == 8 && y == 64 && z == 2;
    }
}
