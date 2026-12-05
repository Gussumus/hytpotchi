package ru.hytpotchi.cosmetics;

import com.mojang.blaze3d.platform.NativeImage;
import java.io.InputStream;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.texture.DynamicTexture;
import net.minecraft.resources.ResourceLocation;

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
	}

	/** Подменить логотип (на главном потоке, когда текстуры игры уже зарегистрированы) */
	static void apply(Minecraft mc) {
		try (InputStream in = Splash.class.getResourceAsStream("/assets/hytpotchi_cosmetics/textures/splash.png")) {
			if (in == null) {
				return;
			}
			DynamicTexture texture = new DynamicTexture(NativeImage.read(in));
			texture.setFilter(true, false);
			mc.getTextureManager().register(new ResourceLocation("minecraft", "textures/gui/title/mojangstudios.png"), texture);
			// В 1.16.5 фон загрузки всегда красный — логотип на нём светлеет, но читается
		} catch (Exception e) {
			System.err.println("[Hytpotchi] Заставка не подключена: " + e);
		}
	}
}
