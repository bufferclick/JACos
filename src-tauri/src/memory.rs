use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryUsage {
    /// Exact sum of process working sets in bytes.
    bytes: u64,
    /// JACos plus the WebView2 processes in its process tree.
    process_count: usize,
}

#[tauri::command]
pub fn get_memory_usage() -> Result<MemoryUsage, String> {
    #[cfg(target_os = "windows")]
    {
        windows_memory::measure()
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Live RAM reporting is currently available in the Windows desktop app only.".to_string())
    }
}

#[cfg(target_os = "windows")]
mod windows_memory {
    use super::MemoryUsage;
    use std::collections::HashSet;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};

    type Handle = *mut c_void;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
    const PROCESS_VM_READ: u32 = 0x0010;
    const ERROR_INVALID_HANDLE: u32 = 6;
    const ERROR_INVALID_PARAMETER: u32 = 87;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        process_id: u32,
        default_heap_id: usize,
        module_id: u32,
        thread_count: u32,
        parent_process_id: u32,
        base_priority: i32,
        flags: u32,
        exe_file: [u16; 260],
    }

    #[repr(C)]
    struct ProcessMemoryCountersEx {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
        fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(access: u32, inherit_handle: i32, process_id: u32) -> Handle;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetLastError() -> u32;
    }

    #[link(name = "psapi")]
    unsafe extern "system" {
        fn GetProcessMemoryInfo(
            process: Handle,
            counters: *mut ProcessMemoryCountersEx,
            size: u32,
        ) -> i32;
    }

    struct OwnedHandle(Handle);

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    fn process_tree(root_pid: u32) -> Result<HashSet<u32>, String> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        let invalid_handle = -1isize as Handle;
        if snapshot.is_null() || snapshot == invalid_handle {
            let error = unsafe { GetLastError() };
            return Err(format!("Windows could not list JACos processes (error {error})."));
        }
        let snapshot = OwnedHandle(snapshot);

        let mut entries = Vec::new();
        let mut entry: ProcessEntry32W = unsafe { zeroed() };
        entry.dw_size = size_of::<ProcessEntry32W>() as u32;
        if unsafe { Process32FirstW(snapshot.0, &mut entry) } == 0 {
            let error = unsafe { GetLastError() };
            return Err(format!("Windows could not read the process list (error {error})."));
        }

        loop {
            entries.push((entry.process_id, entry.parent_process_id));
            entry.dw_size = size_of::<ProcessEntry32W>() as u32;
            if unsafe { Process32NextW(snapshot.0, &mut entry) } == 0 {
                break;
            }
        }

        if !entries.iter().any(|(pid, _)| *pid == root_pid) {
            return Err("Windows could not find the JACos process.".to_string());
        }

        // WebView2 starts its renderer, GPU, and utility processes as children
        // or grandchildren of the Tauri window. Sum the whole live tree.
        let mut owned = HashSet::from([root_pid]);
        loop {
            let mut added = false;
            for (pid, parent_pid) in &entries {
                if owned.contains(parent_pid) && owned.insert(*pid) {
                    added = true;
                }
            }
            if !added {
                break;
            }
        }
        Ok(owned)
    }

    pub fn measure() -> Result<MemoryUsage, String> {
        let root_pid = std::process::id();
        let process_ids = process_tree(root_pid)?;
        let mut bytes = 0_u64;
        let mut process_count = 0_usize;

        for process_id in process_ids {
            let handle = unsafe {
                OpenProcess(
                    PROCESS_QUERY_INFORMATION | PROCESS_VM_READ,
                    0,
                    process_id,
                )
            };
            if handle.is_null() {
                let error = unsafe { GetLastError() };
                // A WebView2 child can exit between the process snapshot and
                // OpenProcess. It is no longer using RAM, so omit that race.
                if error == ERROR_INVALID_PARAMETER {
                    continue;
                }
                return Err(format!(
                    "Windows could not measure JACos process {process_id} (error {error})."
                ));
            }
            let handle = OwnedHandle(handle);

            let mut counters: ProcessMemoryCountersEx = unsafe { zeroed() };
            let counters_size = size_of::<ProcessMemoryCountersEx>() as u32;
            counters.cb = counters_size;
            if unsafe { GetProcessMemoryInfo(handle.0, &mut counters, counters_size) } == 0 {
                let error = unsafe { GetLastError() };
                if error == ERROR_INVALID_HANDLE || error == ERROR_INVALID_PARAMETER {
                    continue;
                }
                return Err(format!(
                    "Windows could not read memory for JACos process {process_id} (error {error})."
                ));
            }

            bytes = bytes
                .checked_add(counters.working_set_size as u64)
                .ok_or_else(|| "The JACos RAM total overflowed.".to_string())?;
            process_count += 1;
        }

        if process_count == 0 {
            return Err("Windows could not measure JACos memory right now.".to_string());
        }

        Ok(MemoryUsage {
            bytes,
            process_count,
        })
    }
}
