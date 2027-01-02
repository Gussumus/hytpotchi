import java.awt.*;
import java.awt.geom.*;
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

/**
 * Рисует заставку Hytpotchi для экрана загрузки Minecraft.
 * Игра рисует логотип двумя половинами: верх текстуры — левая половина, низ — правая.
 * Аргументы: <шрифт.ttf> <splash.png> <preview.png>
 */
public class Splash {
    static final int W = 2048, H = 512;

    public static void main(String[] a) throws Exception {
        Font pixel = Font.createFont(Font.TRUETYPE_FONT, new File(a[0]));
        BufferedImage wide = new BufferedImage(W, H, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = wide.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_OFF);
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);

        String text = "HYTPOTCHI";
        Font f = pixel.deriveFont(Font.PLAIN, 230f);
        g.setFont(f);
        FontMetrics fm = g.getFontMetrics();
        int textW = fm.stringWidth(text);
        int icon = 360, gap = 70;
        int total = icon + gap + textW + 26;
        int x0 = (W - total) / 2;
        int iy = (H - icon) / 2;

        // Значок: скруглённый квадрат с градиентом и кубик (как icon.svg, 64 → icon)
        double s = icon / 64.0;
        AffineTransform keep = g.getTransform();
        g.translate(x0, iy);
        g.scale(s, s);
        g.setPaint(new GradientPaint(0, 0, new Color(0x7cf7b8), 64, 64, new Color(0x14a58c)));
        g.fill(new RoundRectangle2D.Double(0, 0, 64, 64, 32, 32));
        poly(g, 0xf2fff8, 1f, 32, 13, 49, 22.5, 32, 32, 15, 22.5);
        poly(g, 0x0a3a2a, 1f, 15, 22.5, 32, 32, 32, 51, 15, 41.5);
        poly(g, 0x0f5a40, 1f, 49, 22.5, 32, 32, 32, 51, 49, 41.5);
        poly(g, 0xb9f5d6, 1f, 15, 22.5, 32, 32, 32, 36.5, 15, 27);
        poly(g, 0x86e6b6, 1f, 49, 22.5, 32, 32, 32, 36.5, 49, 27);
        poly(g, 0xffffff, 0.18f, 21, 33.5, 24, 33.5, 24, 36.5, 21, 36.5);
        poly(g, 0xffffff, 0.18f, 40, 36, 43, 36, 43, 39, 40, 39);
        poly(g, 0xffffff, 0.18f, 25, 41.5, 28, 41.5, 28, 44.5, 25, 44.5);
        poly(g, 0xffffff, 1f, 50, 8.5, 51.3, 11.7, 54.5, 13, 51.3, 14.3, 50, 17.5, 48.7, 14.3, 45.5, 13, 48.7, 11.7);
        g.setTransform(keep);

        // Надпись: белая сверху, мятная снизу; под ней мягкая мятная тень
        int tx = x0 + icon + gap;
        int ty = H / 2 + (fm.getAscent() - fm.getDescent()) / 2;
        // Жирнее: рисуем со сдвигом (пиксельный шрифт тонкий)
        g.setPaint(new Color(0x14a58c));
        for (int d = 0; d <= 12; d += 2) g.drawString(text, tx + 14 + d, ty + 14);
        g.setPaint(new GradientPaint(0, ty - fm.getAscent(), new Color(0xffffff), 0, ty, new Color(0x7cf7b8)));
        for (int d = 0; d <= 12; d += 2) g.drawString(text, tx + d, ty);
        g.dispose();

        // Размер атласа клиента. Обе половины масштабируем вместе до разрезания.
        BufferedImage strip = new BufferedImage(1024, 256, BufferedImage.TYPE_INT_ARGB);
        Graphics2D scale = strip.createGraphics();
        scale.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
        scale.drawImage(wide, 0, 0, 1024, 256, null);
        scale.dispose();
        BufferedImage tex = new BufferedImage(512, 512, BufferedImage.TYPE_INT_ARGB);
        Graphics2D t = tex.createGraphics();
        t.drawImage(strip.getSubimage(0, 0, 512, 256), 0, 0, null);
        t.drawImage(strip.getSubimage(512, 0, 512, 256), 0, 256, null);
        t.dispose();
        ImageIO.write(tex, "png", new File(a[1]));

        // Превью: как будет на чёрном фоне загрузки
        BufferedImage pv = new BufferedImage(1280, 720, BufferedImage.TYPE_INT_RGB);
        Graphics2D p = pv.createGraphics();
        p.setColor(Color.BLACK);
        p.fillRect(0, 0, 1280, 720);
        p.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
        p.drawImage(tex, 160, 240, 640, 480, 0, 0, 512, 256, null);
        p.drawImage(tex, 640, 240, 1120, 480, 0, 256, 512, 512, null);
        p.setColor(Color.WHITE);
        p.drawRect(340, 540, 600, 10);
        p.fillRect(342, 542, 380, 7);
        p.dispose();
        ImageIO.write(pv, "png", new File(a[2]));
    }

    static void poly(Graphics2D g, int rgb, float alpha, double... xy) {
        Path2D p = new Path2D.Double();
        p.moveTo(xy[0], xy[1]);
        for (int i = 2; i < xy.length; i += 2) p.lineTo(xy[i], xy[i + 1]);
        p.closePath();
        g.setPaint(new Color((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, Math.round(alpha * 255)));
        g.fill(p);
    }
}
