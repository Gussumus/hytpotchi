package ru.hytpotchi.cosmetics;

import com.mojang.blaze3d.platform.NativeImage;
import java.io.IOException;
import java.io.InputStream;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import net.minecraft.client.gui.screens.LoadingOverlay;
import net.minecraft.client.renderer.texture.ReloadableTexture;
import net.minecraft.client.renderer.texture.TextureContents;
import net.minecraft.client.resources.metadata.texture.TextureMetadataSection;
import net.minecraft.server.packs.resources.ResourceManager;

/**
 * Заставка Hytpotchi вместо логотипа Mojang на экране загрузки игры. Игра берёт логотип из текстуры
 * textures/gui/title/mojangstudios.png — после её регистрации (в конструкторе Minecraft) подменяем
 * текстуру своей (assets/hytpotchi_cosmetics/textures/splash.png, рисует mods/cosmetics/splash/Splash.java)
 * и ставим тёмный фон вместо красного. Выключить: -Dhytpotchi.splash=false
 */
public final class Splash {
	private Splash() {}

	static boolean enabled() {
		return !"false".equals(System.getProperty("hytpotchi.splash"));
	}

	static void install() {
		if (enabled()) {
			ClientLifecycleEvents.CLIENT_STARTED.register(Splash::apply);
		}
		// И при выключенной заставке мода: так проверяется заставка из лаунчера (подменённый jar игры)
		registerTestShot();
	}

	/** Для проверки: -Dhytpotchi.splash.shot — снимок экрана загрузки в screenshots/splash.png */
	private static void registerTestShot() {
		if (System.getProperty("hytpotchi.splash.shot") == null) {
			return;
		}
		int[] ticks = {0};
		ClientTickEvents.END_CLIENT_TICK.register(mc -> {
			if (mc.getOverlay() != null && ticks[0] >= 0 && ++ticks[0] == 20) {
				Screenshot.grab(mc.gameDirectory, "splash.png", mc.getMainRenderTarget(), msg -> System.out.println("[Hytpotchi] " + msg.getString()));
				ticks[0] = -1;
			}
		});
	}

	/** Своя текстура под тем же именем: при перезагрузке ресурсов игра перечитает её, а не логотип Mojang */
	static final class Logo extends ReloadableTexture {
		Logo() {
			super(LoadingOverlay.MOJANG_STUDIOS_LOGO_LOCATION);
		}

		@Override
		public TextureContents loadContents(ResourceManager resources) throws IOException {
			try (InputStream in = Splash.class.getResourceAsStream("/assets/hytpotchi_cosmetics/textures/splash.png")) {
				if (in == null) {
					throw new IOException("нет splash.png");
				}
				return new TextureContents(NativeImage.read(in), new TextureMetadataSection(true, true));
			}
		}
	}

	static void apply(Minecraft mc) {
		try {
			mc.getTextureManager().registerAndLoad(LoadingOverlay.MOJANG_STUDIOS_LOGO_LOCATION, new Logo());
			mc.options.darkMojangStudiosBackground().set(true);
		} catch (Exception e) {
			System.err.println("[Hytpotchi] Заставка не подключена: " + e);
		}
	}
}
