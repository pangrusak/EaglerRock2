import { readFileSync } from "node:fs";
const b=readFileSync("build/android/payload/lib/libminecraftpe.so");
const s=b.toString('latin1');
for(const name of ["android_app_entry","android_app_create","android_app_destroy","android_app_read_cmd","android_app_pre_exec_cmd","android_app_post_exec_cmd","android_app_set_window"]){
  console.log(name, s.includes(name));
}
