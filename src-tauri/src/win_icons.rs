use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use base64::Engine;

static ICON_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

#[cfg(windows)]
fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    fn crc32(data: &[u8]) -> u32 {
        let mut crc: u32 = 0xFFFF_FFFF;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                if crc & 1 != 0 {
                    crc = (crc >> 1) ^ 0xEDB8_8320;
                } else {
                    crc >>= 1;
                }
            }
        }
        !crc
    }

    fn adler32(data: &[u8]) -> u32 {
        let (mut a, mut b): (u32, u32) = (1, 0);
        for &byte in data {
            a = (a + byte as u32) % 65521;
            b = (b + a) % 65521;
        }
        (b << 16) | a
    }

    fn push_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let crc = crc32(&out[start..]);
        out.extend_from_slice(&crc.to_be_bytes());
    }

    let mut out = Vec::with_capacity((width * height * 4 + 128) as usize);
    out.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    push_chunk(&mut out, b"IHDR", &ihdr);

    let row_len = (width * 4) as usize;
    let mut raw = Vec::with_capacity((row_len + 1) * height as usize);
    for y in 0..height as usize {
        raw.push(0);
        let start = y * row_len;
        raw.extend_from_slice(&rgba[start..start + row_len]);
    }

    let mut zlib = Vec::with_capacity(raw.len() + 32);
    zlib.extend_from_slice(&[0x78, 0x01]);
    let mut pos = 0;
    while pos < raw.len() {
        let end = (pos + 65535).min(raw.len());
        let is_last = end == raw.len();
        let len = (end - pos) as u16;
        zlib.push(if is_last { 1 } else { 0 });
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&raw[pos..end]);
        pos = end;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());
    push_chunk(&mut out, b"IDAT", &zlib);
    push_chunk(&mut out, b"IEND", &[]);
    out
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;

    pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
    pub const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
    pub const SHGFI_ICON: u32 = 0x0000_0100;
    pub const SHGFI_SMALLICON: u32 = 0x0000_0001;
    pub const SHGFI_USEFILEATTRIBUTES: u32 = 0x0000_0010;
    pub const BI_RGB: u32 = 0;
    pub const DIB_RGB_COLORS: u32 = 0;

    #[repr(C)]
    pub struct ShFileInfoW {
        pub h_icon: *mut c_void,
        pub i_icon: i32,
        pub dw_attributes: u32,
        pub sz_display_name: [u16; 260],
        pub sz_type_name: [u16; 80],
    }

    #[repr(C)]
    #[allow(dead_code)]
    pub struct IconInfo {
        pub f_icon: i32,
        pub x_hotspot: u32,
        pub y_hotspot: u32,
        pub hbm_mask: *mut c_void,
        pub hbm_color: *mut c_void,
    }

    #[repr(C)]
    pub struct BitmapInfoHeader {
        pub bi_size: u32,
        pub bi_width: i32,
        pub bi_height: i32,
        pub bi_planes: u16,
        pub bi_bit_count: u16,
        pub bi_compression: u32,
        pub bi_size_image: u32,
        pub bi_x_pels_per_meter: i32,
        pub bi_y_pels_per_meter: i32,
        pub bi_clr_used: u32,
        pub bi_clr_important: u32,
    }

    #[link(name = "shell32")]
    extern "system" {
        pub fn SHGetFileInfoW(
            psz_path: *const u16,
            dw_file_attributes: u32,
            psfi: *mut ShFileInfoW,
            cb_file_info: u32,
            u_flags: u32,
        ) -> usize;
    }

    #[link(name = "user32")]
    extern "system" {
        #[allow(dead_code)]
        pub fn GetIconInfo(h_icon: *mut c_void, p_icon_info: *mut IconInfo) -> i32;
        pub fn DestroyIcon(h_icon: *mut c_void) -> i32;
        pub fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        pub fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
        pub fn DrawIconEx(
            hdc: *mut c_void,
            x_left: i32,
            y_top: i32,
            h_icon: *mut c_void,
            cx_width: i32,
            cy_height: i32,
            istep_if_ani_cur: u32,
            hbr_flicker_free_draw: *mut c_void,
            di_flags: u32,
        ) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        pub fn DeleteDC(hdc: *mut c_void) -> i32;
        pub fn DeleteObject(ho: *mut c_void) -> i32;
        pub fn SelectObject(hdc: *mut c_void, h: *mut c_void) -> *mut c_void;
        pub fn CreateDIBSection(
            hdc: *mut c_void,
            pbmi: *const BitmapInfoHeader,
            usage: u32,
            ppv_bits: *mut *mut c_void,
            h_section: *mut c_void,
            offset: u32,
        ) -> *mut c_void;
    }

    pub const DI_NORMAL: u32 = 0x0003;
}

#[cfg(windows)]
pub fn get_default_app_name(extension: &str) -> Option<String> {
    #[link(name = "shlwapi")]
    extern "system" {
        fn AssocQueryStringW(
            flags: u32,
            str_kind: u32,
            psz_assoc: *const u16,
            psz_extra: *const u16,
            psz_out: *mut u16,
            pcch_out: *mut u32,
        ) -> i32;
    }

    const ASSOCSTR_FRIENDLYAPPNAME: u32 = 4;
    let ext = if extension.starts_with('.') {
        extension.to_string()
    } else {
        format!(".{extension}")
    };
    let wide: Vec<u16> = ext.encode_utf16().chain(std::iter::once(0)).collect();
    let mut len: u32 = 0;

    unsafe {
        let hr = AssocQueryStringW(0, ASSOCSTR_FRIENDLYAPPNAME, wide.as_ptr(), std::ptr::null(), std::ptr::null_mut(), &mut len);
        if hr != 0 && len == 0 {
            return None;
        }
        if len == 0 || len > 512 {
            return None;
        }
        let mut buf = vec![0u16; len as usize];
        let hr2 = AssocQueryStringW(0, ASSOCSTR_FRIENDLYAPPNAME, wide.as_ptr(), std::ptr::null(), buf.as_mut_ptr(), &mut len);
        if hr2 != 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let name = String::from_utf16_lossy(&buf[..end]).trim().to_string();
        if name.is_empty() { None } else { Some(name) }
    }
}

#[cfg(not(windows))]
pub fn get_default_app_name(_extension: &str) -> Option<String> {
    None
}

#[cfg(windows)]
fn extract_shell_icon_data_url(fake_name: &str, is_dir: bool) -> Option<String> {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use win32::*;

    let wide: Vec<u16> = fake_name.encode_utf16().chain(std::iter::once(0)).collect();
    let attrs = if is_dir {
        FILE_ATTRIBUTE_DIRECTORY
    } else {
        FILE_ATTRIBUTE_NORMAL
    };
    let flags = SHGFI_ICON | SHGFI_SMALLICON | SHGFI_USEFILEATTRIBUTES;

    unsafe {
        let mut shfi: ShFileInfoW = zeroed();
        let res = SHGetFileInfoW(
            wide.as_ptr(),
            attrs,
            &mut shfi,
            size_of::<ShFileInfoW>() as u32,
            flags,
        );
        if res == 0 || shfi.h_icon.is_null() {
            return None;
        }

        let size: i32 = 32;
        let screen_dc = GetDC(std::ptr::null_mut());
        let mem_dc = CreateCompatibleDC(screen_dc);
        let bmi = BitmapInfoHeader {
            bi_size: size_of::<BitmapInfoHeader>() as u32,
            bi_width: size,
            bi_height: -size,
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: BI_RGB,
            bi_size_image: 0,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };

        let mut bits: *mut c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(
            mem_dc,
            &bmi,
            DIB_RGB_COLORS,
            &mut bits,
            std::ptr::null_mut(),
            0,
        );
        if dib.is_null() || bits.is_null() {
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            DestroyIcon(shfi.h_icon);
            return None;
        }

        let old_obj = SelectObject(mem_dc, dib);
        let byte_len = (size * size * 4) as usize;
        std::ptr::write_bytes(bits as *mut u8, 0, byte_len);
        DrawIconEx(
            mem_dc,
            0,
            0,
            shfi.h_icon,
            size,
            size,
            0,
            std::ptr::null_mut(),
            DI_NORMAL,
        );

        let bgra = std::slice::from_raw_parts(bits as *const u8, byte_len);
        let mut rgba = vec![0u8; byte_len];
        for i in (0..byte_len).step_by(4) {
            rgba[i] = bgra[i + 2];
            rgba[i + 1] = bgra[i + 1];
            rgba[i + 2] = bgra[i];
            rgba[i + 3] = bgra[i + 3];
        }

        SelectObject(mem_dc, old_obj);
        DeleteObject(dib);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);
        DestroyIcon(shfi.h_icon);

        let png = encode_rgba_png(size as u32, size as u32, &rgba);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
        Some(format!("data:image/png;base64,{b64}"))
    }
}

pub fn get_shell_icons(keys: Vec<String>) -> HashMap<String, String> {
    let mut result = HashMap::new();
    #[cfg(windows)]
    {
        let mut cache = ICON_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap();
        for key in keys {
            if let Some(url) = cache.get(&key) {
                result.insert(key, url.clone());
                continue;
            }
            let (fake_name, is_dir) = if key == "__dir__" {
                ("folder".to_string(), true)
            } else if key == "__file__" {
                ("file".to_string(), false)
            } else {
                (format!("file.{key}"), false)
            };
            if let Some(url) = extract_shell_icon_data_url(&fake_name, is_dir) {
                cache.insert(key.clone(), url.clone());
                result.insert(key, url);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = keys;
    }
    result
}
