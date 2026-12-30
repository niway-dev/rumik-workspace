//! Windows only: the Job Object that ties a child's life to Rumik's (the speech-to-text sidecar and
//! the AI CLI of `crate::ade`), and the process queries the orphan reaper needs.
//!
//! The child is assigned to a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: when the last
//! handle to the job closes (the [`Job`] is dropped, or Rumik dies by any means) the kernel kills
//! every process in it. If the job cannot be created or the child cannot be assigned, the child
//! is killed and the start fails: an unjobbed sidecar is never left running.
//!
//! NOT COMPILED where it was written (only the Linux target was available): every signature was
//! checked by hand against windows-sys 0.61.2.

use std::ffi::{c_void, OsString};
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command};

use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
    CREATE_NO_WINDOW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};

/// `GetExitCodeProcess` reports this while the process runs.
const STILL_ACTIVE_CODE: u32 = 259;

/// An owned Windows handle, closed on drop.
struct Handle(HANDLE);

// SAFETY: a kernel handle is just an index into the process handle table; any thread may use or
// close it.
unsafe impl Send for Handle {}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: the handle is valid and owned by this value; it is closed exactly once.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

/// The Job Object holding a child and everything it starts.
pub struct Job(Handle);

impl Job {
    fn create() -> io::Result<Job> {
        // SAFETY: both arguments may be null (default security, unnamed job).
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Job(Handle(raw));
        // SAFETY: the struct is plain data and all-zero is a valid value.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the pointer and length describe `info`, which outlives the call.
        let ok = unsafe {
            SetInformationJobObject(
                (job.0).0,
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast::<c_void>(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    fn assign(&self, child: &Child) -> io::Result<()> {
        // SAFETY: both handles are valid; the child handle is owned by `child`, which is alive.
        let ok = unsafe { AssignProcessToJobObject((self.0).0, child.as_raw_handle()) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Kills every process in the job now.
    pub fn terminate(&self) {
        // SAFETY: the job handle is valid for the lifetime of `self`.
        unsafe {
            TerminateJobObject((self.0).0, 1);
        }
    }
}

/// Starts `command` without a console window and puts it in a new kill-on-close job.
pub fn spawn_in_job(mut command: Command) -> io::Result<(Child, Job)> {
    let job = Job::create()?;
    command.creation_flags(CREATE_NO_WINDOW);
    let mut child = command.spawn()?;
    if let Err(error) = job.assign(&child) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    Ok((child, job))
}

fn open(pid: u32, access: u32) -> Option<Handle> {
    // SAFETY: plain integers in; a null return means failure.
    let raw = unsafe { OpenProcess(access, 0, pid) };
    (!raw.is_null()).then_some(Handle(raw))
}

/// The process creation time as a FILETIME (100 ns ticks since 1601).
pub fn start_ticks(pid: u32) -> Option<u64> {
    let process = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    // SAFETY: the handle is valid and the four pointers are live locals.
    let ok =
        unsafe { GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user) };
    (ok != 0).then(|| (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
}

pub fn is_alive(pid: u32) -> bool {
    let Some(process) = open(pid, PROCESS_QUERY_LIMITED_INFORMATION) else {
        return false;
    };
    let mut code = 0u32;
    // SAFETY: the handle is valid and the pointer is a live local.
    let ok = unsafe { GetExitCodeProcess(process.0, &mut code) };
    ok != 0 && code == STILL_ACTIVE_CODE
}

pub fn exe_path(pid: u32) -> Option<PathBuf> {
    let process = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let mut buffer = vec![0u16; 32_768];
    let mut size = buffer.len() as u32;
    // SAFETY: the buffer holds `size` UTF-16 units; the call updates `size` to the length written.
    let ok = unsafe {
        QueryFullProcessImageNameW(
            process.0,
            PROCESS_NAME_WIN32,
            buffer.as_mut_ptr(),
            &mut size,
        )
    };
    (ok != 0).then(|| PathBuf::from(OsString::from_wide(&buffer[..size as usize])))
}

/// `TerminateProcess` on `pid`.
pub fn terminate_process(pid: u32) {
    if let Some(process) = open(pid, PROCESS_TERMINATE) {
        // SAFETY: the handle is valid and has the terminate right.
        unsafe {
            TerminateProcess(process.0, 1);
        }
    }
}
