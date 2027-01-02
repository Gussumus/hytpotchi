import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

/** Legacy Minecraft maps the entire UV square. Keep the supplied wordmark at 1:1. */
public class LegacyAtlas {
    public static void main(String[] args) throws Exception {
        var logo = ImageIO.read(new File(args[0]));
        int side = Math.max(logo.getWidth(), logo.getHeight());
        var atlas = new BufferedImage(side, side, BufferedImage.TYPE_INT_ARGB);
        var g = atlas.createGraphics();
        g.setColor(new java.awt.Color(logo.getRGB(0, 0), true));
        g.fillRect(0, 0, side, side);
        g.drawImage(logo, (side-logo.getWidth())/2, (side-logo.getHeight())/2, null);
        g.dispose();
        ImageIO.write(atlas, "png", new File(args[1]));
    }
}
